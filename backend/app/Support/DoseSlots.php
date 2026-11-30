<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\Setting;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use DateTimeInterface;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Collection;
use Throwable;

/**
 * The medicine chart's one rule: at which times each medicine falls due, in which cell of the chart each dose is
 * filed, and what each cell says now. The chart screen, the Ward view, the To do list, the STAT notice, the dose
 * checks and the printed record all ask here, so they can never disagree, and nothing else reads a frequency word.
 *
 * - A medicine falls due at the times the doctor ticked on the order. An order written before the chart had ticks
 *   follows its word (OD, BD, 1-0-1, 8 hourly…) and the times set in Setup, each day by the times in force that day.
 *   As-needed and STAT orders are never due at a time; anything else written has no set times, and nothing of it is
 *   ever shown as due.
 * - A time is due from an hour before it and overdue an hour after it (a STAT, 30 minutes after it is written). An
 *   unrecorded time is asked about until the same order's next time falls due (a STAT for 24 hours); after that it
 *   is a blank on the chart, so a nurse is never asked to give two doses at once.
 * - A dose given late or early covers the same order's other times within half its shortest interval: those are not
 *   asked. A dose decided at each time (insulin and the like) never covers.
 * - A medicine stopped in a time's due hour, up to the time itself, keeps that time on the chart so a dose given
 *   before the stop can be written up in it. Holding nothing, it reads stopped: no dose was owed, so it is never a
 *   blank to sign, never asked and never listed, and it prints as a time with no dose.
 * - A dose written without a time (before the chart, or from a page not refreshed) is filed in the nearest of the
 *   order's times within three hours when the chart is read, and never written back.
 * - A bottle of an order given as an infusion (a dose given, its end not yet recorded) holds off only the order's next
 *   time after the cell it was given in (a bottle with no cell: the next time after its start), which reads covered
 *   and running while it runs. A later time is asked as usual, naming the bottle still recorded as running, so one
 *   forgotten Finished never silences the order's later bottles. Once the end is recorded, a time whose whole window
 *   passed while the bottle ran stays covered; one whose window is still open is asked at once. A later bottle of the
 *   same order ends an older one's hold from its own start on.
 *
 * Models and settings in, plain arrays out. Nothing here writes, and odd stored data never makes it throw: one bad
 * row must not blank the ward's chart or anyone's To do. Times out are the server's local "Y-m-d H:i".
 */
final class DoseSlots
{
    /** ipd_mar until a doctor changes it in Setup: the booklet's columns and the owner's times (29 Nov 2026). */
    public const DEFAULTS = [
        'columns' => ['06:00', '10:00', '14:00', '18:00', '22:00'],
        'od' => ['10:00'], 'bd' => ['10:00', '22:00'], 'tds' => ['06:00', '14:00', '22:00'], 'qid' => ['06:00', '10:00', '14:00', '18:00'],
        // "1-0-1" is morning and night, "1-1-1" all three, "0-0-1" night, and HS night.
        'morning' => '10:00', 'afternoon' => '14:00', 'night' => '22:00',
        'due_before_minutes' => 60, 'late_after_minutes' => 60, 'stat_late_after_minutes' => 30,
    ];

    /** The times a doctor may change in Setup: the four words and the three parts of the day. Nothing else is stored. */
    public const TIMES = ['od', 'bd', 'tds', 'qid', 'morning', 'afternoon', 'night'];

    /** The words that follow each of those times, as the Setup card lists them. The same table as WORDS below. */
    public const FOLLOWS = [
        'od' => ['OD', 'once daily', 'once a day', 'daily', '24 hourly', 'every 24 hours', 'q24h'],
        'bd' => ['BD', 'BID', 'twice daily', 'twice a day', '12 hourly', 'every 12 hours', 'q12h'],
        'tds' => ['TDS', 'TID', 'thrice daily', 'three times a day', '8 hourly', 'every 8 hours', 'q8h'],
        'qid' => ['QID', 'QDS', 'four times a day', '1-1-1-1'],
        'morning' => ['1-0-0', '1-0-1', '1-1-0', '1-1-1'],
        'afternoon' => ['0-1-0', '0-1-1', '1-1-0', '1-1-1'],
        'night' => ['0-0-1', '1-0-1', '0-1-1', '1-1-1', 'HS', 'at bedtime', 'once at night'],
    ];

    /** A cell takes a dose given from three hours before its time, so a dose given early is filed where it belongs. */
    public const REACH_MINUTES = 180;

    /** The gap kept between two doses of a STAT, an as-needed medicine, or one with no set times. */
    public const SHORT_GAP_MINUTES = 30;

    /** How far an old dose written without a time may be from one of the order's times to be filed in it. */
    private const PLACE_MINUTES = 180;

    /** How long a STAT not recorded is asked about. */
    private const STAT_CHASE_MINUTES = 1440;

    /** The words read as each of the four, exactly, after tidying. */
    private const WORDS = [
        'od' => ['od', 'once daily', 'once a day', 'daily', '24 hourly', '24 hrly', 'every 24 hours', 'q24h'],
        'bd' => ['bd', 'bid', 'twice daily', 'twice a day', '12 hourly', '12 hrly', 'every 12 hours', 'q12h'],
        'tds' => ['tds', 'tid', 'thrice daily', 'three times a day', '8 hourly', '8 hrly', 'every 8 hours', 'q8h'],
        'qid' => ['qid', 'qds', 'four times a day', '1-1-1-1'],
    ];

    /** Words for once a day at night. */
    private const NIGHT_WORDS = ['hs', 'at bedtime', 'bedtime', 'once at night', 'at night'];

    /** An older STAT written as a word, with no STAT mark stored: shown with the as-needed doses and never due. */
    private const STAT_WORDS = ['stat', 'stat dose', 'once stat', 'stat once'];

    /** Given only when needed. Also any word containing "if", "when" or "needed" ("if fever"). */
    private const PRN_WORDS = ['sos', 'prn', 'as needed', 'when required'];

    /** How often each count of times a day is said, for the order form's refusals. */
    private const HOW_OFTEN = [1 => 'once a day', 2 => 'twice a day', 3 => 'three times a day', 4 => 'four times a day'];

    // ---- Settings ----

    /**
     * The chart's times as set in Setup, read once per request and passed to everything else here. A value that
     * cannot be read is taken from DEFAULTS. "periods": every set of the seven times there has been, each with the
     * day it took hold from for older orders (periods()).
     *
     * @return array<string, mixed>
     */
    public static function settings(): array
    {
        try {
            $stored = Setting::find('ipd_mar')?->value;
        } catch (Throwable $e) {
            self::reportQuietly($e);
            $stored = null;
        }

        return self::settingsFrom(is_array($stored) ? $stored : []);
    }

    /**
     * The settings from a stored value: only the seven times and their changes are taken from it; the columns and the
     * windows are always the defaults. The seven times at the top are the newest, those saved last.
     *
     * @param  array<string, mixed>  $stored
     * @return array<string, mixed>
     */
    public static function settingsFrom(array $stored): array
    {
        $periods = self::periodsFrom($stored);
        $settings = array_merge(self::DEFAULTS, self::sevenFrom($periods[count($periods) - 1], self::seven(self::DEFAULTS)));
        $settings['periods'] = $periods;

        return $settings;
    }

    /**
     * Every set of the seven times there has been, oldest first, each with the chart day it took hold from for older
     * orders: the first has none, being in force before any change. A change is kept for good, so each day keeps the
     * times it had, on the chart and on paper, however many changes come after it; only the newest may still be
     * waiting for its day. Saved as they are listed here (with the newest times on top as well).
     *
     * @param  array<string, mixed>  $settings
     * @return list<array<string, mixed>>
     */
    public static function periods(array $settings): array
    {
        $periods = $settings['periods'] ?? null;

        // As settingsFrom() made them. Settings put together in any other way have the one set of times they carry.
        return is_array($periods) && $periods !== [] && array_is_list($periods) ? $periods : [['from' => null] + self::seven($settings)];
    }

    /**
     * The changes of the times, read from what was saved: the list of them as periods() gives it. A value saved before
     * every change was kept (the newest times, the day they take hold, and the times in force before then) is read as
     * two; one with neither, as the one set of times it carries. A change that cannot be read, or whose day is not
     * after the one before it, is left out.
     *
     * @param  array<string, mixed>  $stored
     * @return list<array<string, mixed>>
     */
    private static function periodsFrom(array $stored): array
    {
        $usual = self::seven(self::DEFAULTS);
        $periods = [];
        foreach (is_array($stored['periods'] ?? null) ? array_values($stored['periods']) : [] as $period) {
            if (! is_array($period)) {
                continue;
            }
            $from = $period['from'] ?? null;
            $after = $periods === [] ? null : $periods[count($periods) - 1]['from'];
            if ($periods === []) {
                // The first is in force from the start, whatever day it names.
                $periods[] = ['from' => null] + self::sevenFrom($period, $usual);
            } elseif (is_string($from) && self::isDay($from) && ($after === null || $from > $after)) {
                $periods[] = ['from' => $from] + self::sevenFrom($period, $usual);
            }
        }
        if ($periods !== []) {
            return $periods;
        }

        $newest = self::sevenFrom($stored, $usual);
        $from = $stored['from'] ?? null;
        if (is_string($from) && self::isDay($from) && is_array($stored['before'] ?? null)) {
            return [['from' => null] + self::sevenFrom($stored['before'], $usual), ['from' => $from] + $newest];
        }

        return [['from' => null] + $newest];
    }

    /**
     * The newest of the seven times: what Setup shows and the order form's words pre-tick.
     *
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    public static function seven(array $settings): array
    {
        return self::sevenFrom($settings, self::sevenFrom(self::DEFAULTS, []));
    }

    /**
     * The seven times in force on a chart day: those of the latest change that had taken hold by that day.
     *
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    public static function inForce(array $settings, string $day): array
    {
        return self::sevenFrom(self::periodOn(self::periods($settings), $day), self::seven($settings));
    }

    /**
     * Of a list oldest first, each with the day it holds from (the first, from the start), the one holding on a day.
     *
     * @param  list<array<string, mixed>>  $periods
     * @return array<string, mixed>
     */
    private static function periodOn(array $periods, string $day): array
    {
        for ($i = count($periods) - 1; $i > 0; $i--) {
            if ($periods[$i]['from'] <= $day) {
                return $periods[$i];
            }
        }

        return $periods[0];
    }

    /**
     * @param  array<string, mixed>  $value
     * @param  array<string, mixed>  $fallback
     * @return array<string, mixed>
     */
    private static function sevenFrom(array $value, array $fallback): array
    {
        $out = [];
        foreach (['od' => 1, 'bd' => 2, 'tds' => 3, 'qid' => 4] as $key => $size) {
            $list = $value[$key] ?? null;
            $good = is_array($list) && count($list) === $size && count(array_filter($list, fn ($t) => is_string($t) && self::isTime($t))) === $size && count(array_unique($list)) === $size;
            $out[$key] = $good ? self::sorted($list) : ($fallback[$key] ?? self::DEFAULTS[$key]);
        }
        foreach (['morning', 'afternoon', 'night'] as $key) {
            $time = $value[$key] ?? null;
            $out[$key] = is_string($time) && self::isTime($time) ? $time : ($fallback[$key] ?? self::DEFAULTS[$key]);
        }

        return $out;
    }

    /**
     * The order form's words, each with the times it pre-ticks from the newest settings. Picking one writes its word
     * as How often; the doctor may change the ticks.
     *
     * @param  array<string, mixed>  $settings
     * @return list<array<string, mixed>>
     */
    public static function words(array $settings): array
    {
        $seven = self::seven($settings);
        $words = [];
        foreach (['od' => 'OD', 'bd' => 'BD', 'tds' => 'TDS', 'qid' => 'QID', '1-0-1' => '1-0-1', '1-1-1' => '1-1-1', '0-0-1' => '0-0-1', '1-0-0' => '1-0-0', 'hs' => 'HS', '8_hourly' => '8 hourly', '12_hourly' => '12 hourly'] as $key => $word) {
            $words[] = ['key' => $key, 'label' => $word, 'frequency' => $word, 'ticks' => self::wordTicks(self::tidy($word), $seven) ?? []];
        }
        $words[] = ['key' => 'sos', 'label' => 'SOS / PRN', 'frequency' => 'SOS', 'ticks' => [], 'prn' => true];
        $words[] = ['key' => 'stat', 'label' => 'STAT', 'frequency' => 'STAT', 'ticks' => [], 'stat' => true];

        return $words;
    }

    // ---- Reading an order ----

    /** A frequency as it is read: lower case, single spaces, no dots ("B.D." is "bd"), dashes without spaces round them. */
    public static function tidy(?string $text): string
    {
        $text = str_replace(['–', '—', '‑', '.'], ['-', '-', '-', ''], mb_strtolower((string) $text));
        $text = (string) preg_replace('/\s+/u', ' ', $text);

        return trim((string) preg_replace('/\s*-\s*/u', '-', $text));
    }

    /**
     * How an order is timed: at set times (with those times), as needed, once as a STAT, or with no set times. An
     * older order's times come from its word and the times in force on that chart day; the day left out, the newest.
     *
     * @param  array<string, mixed>  $settings
     * @return array{timing: string, ticks: list<string>, from: ?string}
     */
    public static function timing(AdmissionOrder $o, array $settings, ?string $day = null): array
    {
        return self::timingWith($o, $day !== null && self::isDay($day) ? self::inForce($settings, $day) : self::seven($settings));
    }

    /**
     * @param  array<string, mixed>  $seven
     * @return array{timing: string, ticks: list<string>, from: ?string}
     */
    private static function timingWith(AdmissionOrder $o, array $seven): array
    {
        $none = ['timing' => 'unset', 'ticks' => [], 'from' => null];
        if ($o->kind !== 'medicine') {
            return $none;
        }
        if (self::isStat($o)) {
            return ['timing' => 'stat', 'ticks' => [], 'from' => null];
        }
        $word = self::tidy(self::text($o, 'frequency'));
        // An as-needed medicine, and an older STAT written only as a word: their doses go in the PRN column.
        if (self::isPrn($o) || in_array($word, self::STAT_WORDS, true)) {
            return ['timing' => 'prn', 'ticks' => [], 'from' => null];
        }
        $slots = self::slotsOf($o);
        if ($slots !== null) {
            return $slots === [] ? ['timing' => 'unset', 'ticks' => [], 'from' => 'order'] : ['timing' => 'times', 'ticks' => $slots, 'from' => 'order'];
        }
        $ticks = self::wordTicks($word, $seven);

        return $ticks === null ? $none : ['timing' => 'times', 'ticks' => $ticks, 'from' => 'word'];
    }

    /** A STAT: only an order saved with the STAT mark. An older order that only says "stat" in words never is. */
    public static function isStat(AdmissionOrder $o): bool
    {
        return $o->kind === 'medicine' && self::flag($o, 'stat') === true;
    }

    /**
     * Given only when needed: marked so, or written with a word for it (SOS, PRN, "if fever"). Never a STAT, and never an
     * older order that says "stat".
     *
     * @param  array<string, mixed>  $settings
     */
    public static function isPrn(AdmissionOrder $o, array $settings = []): bool
    {
        if ($o->kind !== 'medicine' || self::isStat($o)) {
            return false;
        }

        return self::flag($o, 'prn') === true || self::isPrnWord(self::tidy(self::text($o, 'frequency')));
    }

    /** Whether a dose given of this medicine must say why it was given: as-needed medicines only. */
    public static function needsReason(AdmissionOrder $o): bool
    {
        return self::isPrn($o);
    }

    /** Whether a tidied word says "as needed". */
    public static function isPrnWord(string $word): bool
    {
        return in_array($word, self::PRN_WORDS, true) || preg_match('/\b(if|when|needed)\b/u', $word) === 1;
    }

    /** Whether a tidied word is a STAT on its own ("Stat", "stat dose"). */
    public static function isStatWord(string $word): bool
    {
        return in_array($word, self::STAT_WORDS, true);
    }

    /**
     * The hours of a word read as "every N hours" (8 hourly, 8th hrly, every 6 hours, q6h), from 1 to 72, or null.
     * 8, 12 and 24 follow TDS, BD and OD; any other number has no set times.
     */
    public static function hourly(?string $frequency): ?int
    {
        $word = self::tidy($frequency);
        if (preg_match('/^([0-9]+)(st|nd|rd|th)? ?-? ?(hourly|hrly|hr|hrs|hours)$/', $word, $m) === 1
            || preg_match('/^every ([0-9]+) ?(h|hr|hrs|hour|hours)$/', $word, $m) === 1
            || preg_match('/^q ?([0-9]+) ?h(r|rs|ourly)?$/', $word, $m) === 1) {
            $hours = (int) $m[1];

            return $hours >= 1 && $hours <= 72 ? $hours : null;
        }

        return null;
    }

    /**
     * How many times a day a tidied word gives, when it is read as set times, or null. The order form checks the
     * doctor's ticks against it.
     */
    public static function timesADay(string $word): ?int
    {
        foreach (['od' => 1, 'bd' => 2, 'tds' => 3, 'qid' => 4] as $key => $count) {
            if (in_array($word, self::WORDS[$key], true)) {
                return $count;
            }
        }
        if (in_array($word, self::NIGHT_WORDS, true)) {
            return 1;
        }
        if (($parts = self::dayParts($word)) !== null) {
            $count = count(array_filter($parts));

            return $count > 0 ? $count : null;
        }

        return match (self::hourly($word)) {
            8 => 3, 12 => 2, 24 => 1, default => null,
        };
    }

    /** How a count of times a day is said: "twice a day". */
    public static function howOften(int $count): string
    {
        return self::HOW_OFTEN[$count] ?? "{$count} times a day";
    }

    /**
     * The times a tidied word reads as, with these seven times, or null when it is not read as set times.
     *
     * @param  array<string, mixed>  $seven
     * @return list<string>|null
     */
    private static function wordTicks(string $word, array $seven): ?array
    {
        foreach (['od', 'bd', 'tds', 'qid'] as $key) {
            if (in_array($word, self::WORDS[$key], true)) {
                return $seven[$key];
            }
        }
        if (in_array($word, self::NIGHT_WORDS, true)) {
            return [$seven['night']];
        }
        if (($parts = self::dayParts($word)) !== null) {
            $ticks = [];
            foreach (['morning', 'afternoon', 'night'] as $i => $part) {
                if ($parts[$i]) {
                    $ticks[] = $seven[$part];
                }
            }

            return $ticks === [] ? null : self::sorted(array_unique($ticks));
        }

        return match (self::hourly($word)) {
            8 => $seven['tds'], 12 => $seven['bd'], 24 => $seven['od'], default => null,
        };
    }

    /**
     * A three-part word such as 1-0-1, ½-0-½ or 1/2-0-1/2: whether each of morning, afternoon and night is given.
     *
     * @return array{0: bool, 1: bool, 2: bool}|null
     */
    private static function dayParts(string $word): ?array
    {
        if (preg_match('/^([0-9½\/]+)-([0-9½\/]+)-([0-9½\/]+)$/u', $word, $m) !== 1) {
            return null;
        }
        $given = fn (string $part) => preg_match('/^0+$/', $part) !== 1;

        return [$given($m[1]), $given($m[2]), $given($m[3])];
    }

    /**
     * The times the doctor ticked on the order, or null for an older order (none stored, or none that can be read).
     *
     * @return list<string>|null
     */
    private static function slotsOf(AdmissionOrder $o): ?array
    {
        try {
            $slots = $o->slots;
        } catch (Throwable) {
            return null;
        }
        if (! is_array($slots)) {
            return null;
        }
        $good = array_values(array_filter($slots, fn ($t) => is_string($t) && self::isTime($t)));
        if ($good === [] && $slots !== []) {
            return null;
        }

        return self::sorted(array_unique($good));
    }

    /**
     * Half the shortest gap between this order's times on that day, counting the gap from the last time to the next
     * day's first: how close two doses of it may be before the second is questioned, and how near a dose covers
     * another time. One time a day gives 12 hours; a STAT, an as-needed medicine or no set times, 30 minutes.
     *
     * @param  array<string, mixed>  $settings
     */
    public static function minGapMinutes(AdmissionOrder $o, array $settings, string $day): int
    {
        if (! self::isDay($day)) {
            return self::SHORT_GAP_MINUTES;
        }
        $today = self::timing($o, $settings, $day);
        if ($today['timing'] !== 'times') {
            return self::SHORT_GAP_MINUTES;
        }

        return self::gapFrom($today['ticks'], self::timing($o, $settings, self::nextDay($day))['ticks']);
    }

    /**
     * @param  list<string>  $ticks
     * @param  list<string>  $nextTicks
     */
    private static function gapFrom(array $ticks, array $nextTicks): int
    {
        if ($ticks === []) {
            return self::SHORT_GAP_MINUTES;
        }
        $minutes = array_map(fn (string $t) => self::minutesOf($t), $ticks);
        sort($minutes);
        $gaps = [];
        for ($i = 1; $i < count($minutes); $i++) {
            $gaps[] = $minutes[$i] - $minutes[$i - 1];
        }
        $first = $nextTicks !== [] ? min(array_map(fn (string $t) => self::minutesOf($t), $nextTicks)) : $minutes[0];
        $gaps[] = 1440 + $first - $minutes[count($minutes) - 1];
        $gaps = array_filter($gaps, fn (int $gap) => $gap > 0);

        return $gaps === [] ? self::SHORT_GAP_MINUTES : intdiv(min($gaps), 2);
    }

    /**
     * Whether two orders of one stay are the same medicine: both medicines, running or stopped, with the same name
     * once case, dots, spaces and the words STAT, SOS and PRN are set aside. Two different orders only.
     */
    public static function sameMedicine(AdmissionOrder $a, AdmissionOrder $b): bool
    {
        if ($a === $b || ($a->id !== null && $a->id === $b->id)) {
            return false;
        }
        if ($a->kind !== 'medicine' || $b->kind !== 'medicine' || (int) $a->admission_id !== (int) $b->admission_id) {
            return false;
        }
        $name = self::tidyTitle($a->title);

        return $name !== '' && $name === self::tidyTitle($b->title);
    }

    private static function tidyTitle(?string $title): string
    {
        $title = (string) preg_replace('/\b(stat|sos|prn)\b/u', ' ', str_replace('.', '', mb_strtolower((string) $title)));

        return trim((string) preg_replace('/\s+/u', ' ', $title));
    }

    // ---- The chart of a stay ----

    /**
     * The days a stay's chart covers: from the day of admission to the day of discharge, or today.
     *
     * @return array{from: string, to: string}
     */
    public static function stayOf(Admission $a, CarbonInterface $now): array
    {
        $today = self::immutable($now)->toDateString();
        $from = self::dayOf(self::raw($a, 'admitted_at')) ?? $today;
        $to = $a->status === 'admitted' ? $today : (self::dayOf(self::raw($a, 'discharged_at')) ?? $today);

        return ['from' => $from, 'to' => max($from, $to)];
    }

    /**
     * The medication administration record of one stay, for the days from..to: every medicine order that ran on
     * those days (and every telephone order still to be confirmed), its cells day by day, and the words of the order
     * form. The orders must come with their doses, and best with their doses' givers and the order's people loaded.
     * Who is looking decides only which entries may be removed now. The caller adds who may be named on a telephone
     * order ("doctors").
     *
     * @param  Collection<int, AdmissionOrder>  $medicineOrders
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    public static function grid(Admission $a, Collection $medicineOrders, string $from, string $to, CarbonInterface $now, array $settings, ?int $viewerId = null): array
    {
        $now = self::immutable($now);
        $orders = $medicineOrders->filter(fn ($o) => $o instanceof AdmissionOrder && $o->kind === 'medicine')->values();
        $charts = [];
        foreach ($orders as $o) {
            $charts[$o->id] = self::chartOf($o, $a, $o->doses, $now, $settings);
        }
        $same = self::sameOf($orders, $charts);

        $rows = [];
        $listed = [];
        $columns = is_array($settings['columns'] ?? null) ? $settings['columns'] : self::DEFAULTS['columns'];
        foreach (self::daysBetween($from, $to) as $day) {
            foreach ($orders as $o) {
                $row = self::rowOn($charts[$o->id], $day, $now, $same[$o->id], $viewerId);
                if ($row !== null) {
                    $rows[$day][$o->id] = $row;
                    $listed[$o->id] = true;
                    $columns = array_merge($columns, array_keys($row['cells']));
                }
            }
            $rows[$day] ??= [];
        }
        // A telephone order still to be confirmed is always listed, whatever the days shown.
        foreach ($orders as $o) {
            if ($o->isTelephone() && self::moment(self::raw($o, 'confirmed_at')) === null) {
                $listed[$o->id] = true;
            }
        }

        $shown = $orders->filter(fn (AdmissionOrder $o) => isset($listed[$o->id]))
            ->sort(fn (AdmissionOrder $x, AdmissionOrder $y) => [self::statWaiting($charts[$x->id], $now) ? 0 : 1, $charts[$x->id]['started'], $x->id] <=> [self::statWaiting($charts[$y->id], $now) ? 0 : 1, $charts[$y->id]['started'], $y->id])
            ->values();
        $columns = array_values(array_unique(array_filter($columns, fn ($t) => is_string($t) && self::isTime($t))));
        sort($columns);

        $days = [];
        foreach ($rows as $day => $byOrder) {
            $dayRows = [];
            foreach ($shown as $o) {
                if (isset($byOrder[$o->id])) {
                    $row = $byOrder[$o->id];
                    // An empty set of cells is still sent as {} (the contract's Record of cells).
                    $row['cells'] = $row['cells'] === [] ? new \stdClass : $row['cells'];
                    $dayRows[] = $row;
                }
            }
            $days[] = ['date' => $day, 'rows' => $dayRows];
        }

        return [
            'now' => self::fmt($now),
            'from' => $from,
            'to' => $to,
            'stay' => self::stayOf($a, $now),
            'open' => $a->status === 'admitted',
            'columns' => $columns,
            'orders' => $shown->map(fn (AdmissionOrder $o) => self::orderOut($charts[$o->id], $now, $same[$o->id]))->all(),
            'days' => $days,
            'words' => self::words($settings),
            'doctors' => [],
        ];
    }

    /**
     * What is due now on the ward, for each admitted stay given: STATs still to be given, times overdue and due now,
     * the medicines with no set times, and when the next time falls. Never an as-needed medicine, one with no set
     * times, a time covered by another dose, a stopped order, a closed case or a time already recorded. Each stay is
     * worked out on its own: one that cannot be is marked failed, with nothing listed. Reads the stays' medicine
     * orders (with who wrote them), their doses since the day before yesterday (with who recorded them) and each
     * order's last dose given, in a handful of queries whatever the number of beds.
     *
     * @param  Collection<int, Admission>  $admitted
     * @param  array<string, mixed>  $settings
     * @return array<int, array{stat: list<array<string, mixed>>, overdue: list<array<string, mixed>>, due: list<array<string, mixed>>, untimed: list<array<string, mixed>>, next: ?string, failed: bool}>
     */
    public static function ward(Collection $admitted, CarbonInterface $now, array $settings): array
    {
        $now = self::immutable($now);
        $cases = $admitted->filter(fn ($a) => $a instanceof Admission && $a->status === 'admitted')->keyBy('id');
        $failed = ['stat' => [], 'overdue' => [], 'due' => [], 'untimed' => [], 'next' => null, 'failed' => true];
        if ($cases->isEmpty()) {
            return [];
        }

        $loaded = self::safely(function () use ($cases, $now) {
            $orders = AdmissionOrder::query()->whereIn('admission_id', $cases->keys()->all())->where('kind', 'medicine')
                ->with(['orderer:id,name', 'telephoneDoctor:id,name'])->orderBy('id')->get();
            $ids = $orders->pluck('id')->all();
            $doses = AdmissionDose::query()->whereIn('admission_order_id', $ids)
                ->where('given_at', '>=', $now->subDays(2)->startOfDay()->format('Y-m-d H:i:s'))
                ->with('giver:id,name')->orderBy('given_at')->orderBy('id')->get()->groupBy('admission_order_id');
            $last = AdmissionDose::query()->whereIn('admission_order_id', $ids)->where('status', 'given')
                ->groupBy('admission_order_id')->selectRaw('admission_order_id, MAX(given_at) as last_at')->pluck('last_at', 'admission_order_id');

            return [$orders, $doses, $last];
        }, null);
        if ($loaded === null) {
            return $cases->map(fn () => $failed)->all();
        }
        [$orders, $doses, $last] = $loaded;
        // The bottles still recorded as running, however long ago they were started (the doses above go back two days
        // only), read on their own: a database not yet given the nursing chart's columns loses only the running words.
        $doses = self::safely(fn () => self::withOpenBottles($orders, $doses), $doses);
        $ordersOf = $orders->groupBy('admission_id');

        $out = [];
        foreach ($cases as $id => $a) {
            $out[$id] = self::safely(fn () => self::wardBed($a, collect($ordersOf->get($id, [])), $doses, $last, $now, $settings), $failed);
        }

        return $out;
    }

    /**
     * The doses the Ward view reads, with every bottle still recorded as running of the stays' infusion orders added,
     * however long ago it was started, each with its rate changes; and who stopped an order whose bottle still runs.
     * Nothing more is read when no order is given as an infusion, and never one query a bed.
     *
     * @param  Collection<int, AdmissionOrder>  $orders
     * @param  Collection<int|string, Collection<int, AdmissionDose>>  $doses
     * @return Collection<int|string, Collection<int, AdmissionDose>>
     */
    private static function withOpenBottles(Collection $orders, Collection $doses): Collection
    {
        $infusions = $orders->filter(fn ($o) => $o instanceof AdmissionOrder && self::infusionOf($o) !== null);
        if ($infusions->isEmpty()) {
            return $doses;
        }
        $open = AdmissionDose::query()->whereIn('admission_order_id', $infusions->pluck('id')->all())->where('status', 'given')->whereNull('ended_at')
            ->with(['giver:id,name', 'rates'])->orderBy('given_at')->orderBy('id')->get();
        if ($open->isEmpty()) {
            return $doses;
        }
        $stopped = $infusions->filter(fn (AdmissionOrder $o) => self::raw($o, 'stopped_at') !== null && $open->contains('admission_order_id', $o->id))->values();
        if ($stopped->isNotEmpty()) {
            (new EloquentCollection($stopped->all()))->load('stopper:id,name');
        }
        $merged = $doses->map(fn ($list) => collect($list));
        foreach ($open->groupBy('admission_order_id') as $orderId => $bottles) {
            $kept = collect($merged->get($orderId, []))->keyBy('id');
            foreach ($bottles as $bottle) {
                // The one read with its rate changes.
                $kept[$bottle->id] = $bottle;
            }
            $merged[$orderId] = $kept->values();
        }

        return $merged;
    }

    /**
     * The cell a dose is recorded for: one of the order's times on that day's chart (or a time that already holds an
     * entry), the STAT on its day, or the as-needed lane. Null when the medicine is not charted there. The cell comes
     * with its window: reach_from to window_to are the times a dose given may carry to be filed in it. The order must
     * come with its doses.
     *
     * @param  array<string, mixed>  $settings
     * @param  iterable<AdmissionOrder>  $others  the same medicine's other orders of the stay, with their doses
     * @return array<string, mixed>|null
     */
    public static function cell(AdmissionOrder $o, string $slot, string $day, Admission $a, CarbonInterface $now, array $settings, iterable $others = []): ?array
    {
        $now = self::immutable($now);
        $chart = self::chartOf($o, $a, $o->doses, $now, $settings);
        $otherCharts = [];
        foreach ($others as $other) {
            $otherCharts[] = self::chartOf($other, $a, $other->doses, $now, $settings);
        }
        if ($slot === 'PRN') {
            return $chart['kind'] === 'prn' ? ['slot' => 'PRN', 'day' => $day, 'doses' => []] : null;
        }
        if ($slot === 'STAT') {
            return $chart['kind'] === 'stat' ? self::statCell($chart, $now, $otherCharts, null) + ['day' => $chart['started']->toDateString()] : null;
        }
        if ($chart['kind'] !== 'times' || ! self::isTime($slot) || ! self::isDay($day) || ! in_array($slot, self::slotsOn($chart, $day), true)) {
            return null;
        }

        return self::timeCell($chart, $day, $slot, $now, $otherCharts, null) + ['day' => $day];
    }

    /**
     * The doses already in a cell, old ones written without a time and filed there included.
     *
     * @param  array<string, mixed>  $settings
     * @return Collection<int, AdmissionDose>
     */
    public static function entriesIn(AdmissionOrder $o, string $slot, string $day, array $settings, ?Admission $a = null, ?CarbonInterface $now = null): Collection
    {
        $a ??= $o->admission;
        if (! $a instanceof Admission) {
            return collect();
        }
        $chart = self::chartOf($o, $a, $o->doses, self::immutable($now ?? CarbonImmutable::now()), $settings);

        return collect($chart['entries'])
            ->filter(fn (array $e) => in_array($e['lane'], ['cell', 'stat'], true) && $e['cell'] === $slot && ($slot === 'STAT' || $e['day'] === $day))
            ->map(fn (array $e) => $e['dose'])->values();
    }

    /**
     * The given doses nearest a new dose given at this time: the nearest of this order's, when it is within the
     * order's shortest gap (half its interval), and the nearest of the same medicine under another order, when it is
     * within the larger of the two orders' gaps. What is asked before a second dose is recorded.
     *
     * @param  array<string, mixed>  $settings
     * @param  iterable<AdmissionOrder>  $others  the same medicine's other orders of the stay, with their doses
     * @return array{same: array<string, mixed>|null, other: array<string, mixed>|null}
     */
    public static function closest(AdmissionOrder $o, CarbonInterface $at, string $day, Admission $a, CarbonInterface $now, array $settings, iterable $others = []): array
    {
        $now = self::immutable($now);
        $at = self::immutable($at);
        $chart = self::chartOf($o, $a, $o->doses, $now, $settings);
        $gap = self::gapOf($chart, $day);

        $same = null;
        foreach ($chart['entries'] as $e) {
            $apart = abs($e['at']->getTimestamp() - $at->getTimestamp());
            if ($e['status'] === 'given' && $apart <= $gap * 60 && ($same === null || $apart < $same['seconds'])) {
                $same = ['seconds' => $apart, 'at' => $e['at'], 'minutes' => intdiv($apart, 60), 'slot' => self::filedSlot($e), 'slot_on' => self::filedDay($e)];
            }
        }

        $other = null;
        foreach ($others as $order) {
            $theirs = self::chartOf($order, $a, $order->doses, $now, $settings);
            $limit = max($gap, self::gapOf($theirs, $day)) * 60;
            foreach ($theirs['entries'] as $e) {
                $apart = abs($e['at']->getTimestamp() - $at->getTimestamp());
                if ($e['status'] === 'given' && $apart <= $limit && ($other === null || $apart < $other['seconds'])) {
                    $other = ['seconds' => $apart, 'at' => $e['at'], 'minutes' => intdiv($apart, 60), 'order' => $order];
                }
            }
        }

        return ['same' => $same, 'other' => $other];
    }

    /**
     * Runs one reader of the chart. Whatever goes wrong is reported and the fallback is given instead, so the medicine
     * chart never takes down the rest of a screen or a list.
     */
    public static function safely(callable $build, mixed $fallback): mixed
    {
        try {
            return $build();
        } catch (Throwable $e) {
            self::reportQuietly($e);

            return $fallback;
        }
    }

    // ---- How one order's doses are filed ----

    /**
     * One medicine order and its doses, each filed: in a cell (one of the order's times, or its STAT), the as-needed
     * lane, or other times.
     *
     * @param  iterable<mixed>  $doses
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    private static function chartOf(AdmissionOrder $o, Admission $a, iterable $doses, CarbonImmutable $now, array $settings): array
    {
        $admitted = self::moment(self::raw($a, 'admitted_at'));
        $newest = self::timingWith($o, self::seven($settings));
        $chart = [
            'order' => $o,
            'kind' => $newest['timing'],
            'ticks_by_day' => self::ticksByDay($o, $newest, $settings),
            'ticks_from' => $newest['from'],
            'started' => self::moment(self::raw($o, 'started_at')) ?? self::moment(self::raw($o, 'created_at')) ?? $admitted ?? $now,
            // Read to the minute, as every screen and print shows it: a stop pressed at 10:00:20 is a stop at 10:00.
            'stopped' => self::moment(self::raw($o, 'stopped_at'))?->startOfMinute(),
            'admitted' => $admitted,
            'discharged' => self::moment(self::raw($a, 'discharged_at')),
            'open' => $a->status === 'admitted',
            'each_time' => self::flag($o, 'dose_each_time') === true,
            // Given as an infusion (fluid or drug), as the doctor marked it: its doses given are bottles.
            'infusion' => self::infusionOf($o),
            'due_before' => self::minutesSetting($settings, 'due_before_minutes'),
            'late_after' => self::minutesSetting($settings, 'late_after_minutes'),
            'stat_late_after' => self::minutesSetting($settings, 'stat_late_after_minutes'),
            'entries' => [],
            'bottles' => [],
        ];

        $entries = [];
        foreach ($doses as $dose) {
            $at = $dose instanceof AdmissionDose ? self::moment(self::raw($dose, 'given_at')) : null;
            if ($at === null) {
                continue;
            }
            $slot = self::raw($dose, 'slot');
            $entries[] = [
                'dose' => $dose, 'id' => (int) $dose->id, 'at' => $at, 'status' => (string) $dose->status,
                'slot' => is_string($slot) && $slot !== '' ? $slot : null, 'slot_on' => self::dayOf(self::raw($dose, 'slot_on')),
                'lane' => 'other', 'day' => $at->toDateString(), 'cell' => null, 'placed' => false,
                // A bottle's end as recorded; never before its start (an odd row is read as ended at its start).
                'ended' => ($ended = self::moment(self::raw($dose, 'ended_at'))) !== null && $ended < $at ? $at : $ended,
            ];
        }
        usort($entries, fn (array $x, array $y) => [$x['at'], $x['id']] <=> [$y['at'], $y['id']]);
        $chart['entries'] = self::file($chart, $entries);
        $chart['bottles'] = self::bottlesOf($chart);

        return $chart;
    }

    /** How an order is given as an infusion, as the doctor marked it (fluid or drug), or null: never read from its words. */
    private static function infusionOf(AdmissionOrder $o): ?string
    {
        $infusion = self::text($o, 'infusion');

        return $o->kind === 'medicine' && in_array($infusion, AdmissionOrder::INFUSIONS, true) ? $infusion : null;
    }

    /**
     * An infusion order's bottles, its doses given, oldest first. Each holds off one time of a timed order (the next
     * after the cell it was given in, or, with no cell, the next after its start) until its end, or until a later
     * bottle of the order was started, whichever came first: null while it is still recorded as running and no later
     * bottle has been started. Nothing for an order that is not given as an infusion.
     *
     * @param  array<string, mixed>  $chart
     * @return list<array{entry: array<string, mixed>, holds: ?CarbonImmutable, until: ?CarbonImmutable, later: ?CarbonImmutable}>
     */
    private static function bottlesOf(array $chart): array
    {
        if ($chart['infusion'] === null) {
            return [];
        }
        $given = array_values(array_filter($chart['entries'], fn (array $e) => $e['status'] === 'given'));
        $bottles = [];
        foreach ($given as $i => $e) {
            $later = isset($given[$i + 1]) ? $given[$i + 1]['at'] : null;
            $until = $e['ended'];
            if ($later !== null && ($until === null || $later < $until)) {
                $until = $later;
            }
            $bottles[] = ['entry' => $e, 'holds' => self::heldTime($chart, $e), 'until' => $until, 'later' => $later];
        }

        return $bottles;
    }

    /**
     * The one time of a timed order a bottle holds off: the next after the cell it was given in, or, given with no cell,
     * the next after its start. Null for an order with no set times.
     *
     * @param  array<string, mixed>  $chart
     * @param  array<string, mixed>  $e
     */
    private static function heldTime(array $chart, array $e): ?CarbonImmutable
    {
        if ($chart['kind'] !== 'times') {
            return null;
        }
        if ($e['lane'] === 'cell' && is_string($e['cell']) && self::isTime($e['cell'])) {
            return self::nextTickAt($chart, $e['day'], $e['cell']);
        }
        $day = $e['at']->toDateString();
        for ($i = 0; $i < 8; $i++) {
            foreach (self::ticksOn($chart, $day) as $tick) {
                $at = self::atOn($day, $tick);
                if ($at > $e['at']) {
                    return $at;
                }
            }
            $day = self::nextDay($day);
        }

        return null;
    }

    /**
     * The bottle that holds off this time of the order, if one does: while it runs, and after its end when the time's
     * whole window had passed by then (that time was never owed, as on paper).
     *
     * @param  array<string, mixed>  $chart
     * @return array<string, mixed>|null the bottle's entry
     */
    private static function runningCover(array $chart, CarbonImmutable $at, CarbonImmutable $windowTo): ?array
    {
        foreach (array_reverse($chart['bottles']) as $bottle) {
            if ($bottle['holds'] !== null && $bottle['holds']->equalTo($at) && ($bottle['until'] === null || $bottle['until'] >= $windowTo)) {
                return $bottle['entry'];
            }
        }

        return null;
    }

    /**
     * The latest bottle of the order still recorded as running that was started before this moment: when a later time
     * of the order is asked, the ward is told to check it.
     *
     * @param  array<string, mixed>  $chart
     * @return array<string, mixed>|null the bottle's entry
     */
    private static function openBefore(array $chart, CarbonImmutable $at): ?array
    {
        $found = null;
        foreach ($chart['bottles'] as $bottle) {
            if ($bottle['entry']['ended'] === null && $bottle['entry']['at'] < $at) {
                $found = $bottle['entry'];
            }
        }

        return $found;
    }

    /**
     * The bottles of the order still recorded as running, oldest first.
     *
     * @param  array<string, mixed>  $chart
     * @return list<array<string, mixed>> their entries
     */
    private static function openBottles(array $chart): array
    {
        return array_values(array_map(fn (array $b) => $b['entry'], array_filter($chart['bottles'], fn (array $b) => $b['entry']['ended'] === null)));
    }

    /**
     * The bottle running at a moment, for the check before another is started: of this order, or else of the same
     * medicine under another order given as an infusion. A bottle runs from its start until its end is recorded; the
     * latest started of those running then is named.
     *
     * @param  array<string, mixed>  $settings
     * @param  iterable<AdmissionOrder>  $others  the same medicine's other orders of the stay, with their doses
     * @return array{at: CarbonImmutable, by: ?string, order: ?AdmissionOrder}|null
     */
    public static function runningAt(AdmissionOrder $o, CarbonInterface $at, Admission $a, CarbonInterface $now, array $settings, iterable $others = []): ?array
    {
        $now = self::immutable($now);
        $at = self::immutable($at);
        $running = function (array $chart) use ($at): ?array {
            $found = null;
            foreach ($chart['bottles'] as $bottle) {
                $e = $bottle['entry'];
                if ($e['at'] <= $at && ($e['ended'] === null || $e['ended'] > $at)) {
                    $found = $e;
                }
            }

            return $found;
        };
        $own = $running(self::chartOf($o, $a, $o->doses, $now, $settings));
        if ($own !== null) {
            return ['at' => $own['at'], 'by' => self::nameOf($own['dose'], 'giver'), 'order' => null];
        }
        foreach ($others as $other) {
            $theirs = $running(self::chartOf($other, $a, $other->doses, $now, $settings));
            if ($theirs !== null) {
                return ['at' => $theirs['at'], 'by' => self::nameOf($theirs['dose'], 'giver'), 'order' => $other];
            }
        }

        return null;
    }

    /**
     * Files each dose. A dose recorded for a time keeps it; an old one written without a time goes to the nearest of
     * the order's times on its day or the day before within three hours (a tie to the earlier), a STAT's within three
     * hours before to a day after it was written, an as-needed medicine's in its lane. Anything else is under other
     * times, on the day it was given.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $entries
     * @return list<array<string, mixed>>
     */
    private static function file(array $chart, array $entries): array
    {
        $kind = $chart['kind'];
        $statDay = $chart['started']->toDateString();
        foreach ($entries as $i => $e) {
            $slot = $e['slot'];
            if ($kind === 'times' && $slot !== null && self::isTime($slot) && $e['slot_on'] !== null) {
                $entries[$i] = ['lane' => 'cell', 'day' => $e['slot_on'], 'cell' => $slot] + $e;
            } elseif ($kind === 'stat' && $slot === 'STAT') {
                $entries[$i] = ['lane' => 'stat', 'day' => $statDay, 'cell' => 'STAT'] + $e;
            } elseif ($kind === 'prn' && $slot === 'PRN') {
                $entries[$i] = ['lane' => 'prn', 'day' => $e['slot_on'] ?? $e['day'], 'cell' => 'PRN'] + $e;
            }
        }
        foreach ($entries as $i => $e) {
            if ($e['slot'] !== null) {
                continue;
            }
            if ($kind === 'times') {
                $place = self::placeOf($chart, $entries, $e['at']);
                if ($place !== null) {
                    $entries[$i] = ['lane' => 'cell', 'day' => $place[0], 'cell' => $place[1], 'placed' => true] + $e;
                }
            } elseif ($kind === 'stat') {
                $started = $chart['started'];
                if ($e['at'] >= $started->subMinutes(self::PLACE_MINUTES) && $e['at'] <= $started->addMinutes(self::STAT_CHASE_MINUTES)) {
                    $entries[$i] = ['lane' => 'stat', 'day' => $statDay, 'cell' => 'STAT', 'placed' => true] + $e;
                }
            } elseif ($kind === 'prn') {
                $entries[$i] = ['lane' => 'prn', 'cell' => 'PRN'] + $e;
            }
        }

        return $entries;
    }

    /**
     * The cell an old dose written without a time is filed in: the nearest of the order's times on the chart of its
     * day or the day before, within three hours, a tie going to the earlier time.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $entries
     * @return array{0: string, 1: string}|null
     */
    private static function placeOf(array $chart, array $entries, CarbonImmutable $at): ?array
    {
        $best = null;
        foreach ([$at->subDay()->toDateString(), $at->toDateString()] as $day) {
            $recorded = [];
            foreach ($entries as $e) {
                if ($e['lane'] === 'cell' && ! $e['placed'] && $e['day'] === $day) {
                    $recorded[] = $e['cell'];
                }
            }
            foreach (self::ticksOn($chart, $day) as $tick) {
                $tickAt = self::atOn($day, $tick);
                if (! self::onChart($chart, $tickAt) && ! in_array($tick, $recorded, true)) {
                    continue;
                }
                $apart = abs($at->getTimestamp() - $tickAt->getTimestamp());
                if ($apart <= self::PLACE_MINUTES * 60 && ($best === null || $apart < $best[2])) {
                    $best = [$day, $tick, $apart];
                }
            }
        }

        return $best === null ? null : [$best[0], $best[1]];
    }

    /**
     * An order's times from each chart day they change on, oldest first, the first in force from the start. An order
     * written with its own times (or with none) keeps them every day. One that follows its word takes each change of
     * the times in Setup from the day that change took hold, so every day keeps the times it had.
     *
     * @param  array{timing: string, ticks: list<string>, from: ?string}  $newest
     * @param  array<string, mixed>  $settings
     * @return list<array{from: ?string, ticks: list<string>}>
     */
    private static function ticksByDay(AdmissionOrder $o, array $newest, array $settings): array
    {
        if ($newest['timing'] !== 'times' || $newest['from'] !== 'word') {
            return [['from' => null, 'ticks' => $newest['ticks']]];
        }
        $word = self::tidy(self::text($o, 'frequency'));
        $byDay = [];
        foreach (self::periods($settings) as $period) {
            $ticks = self::wordTicks($word, $period) ?? [];
            if ($byDay === []) {
                $byDay[] = ['from' => null, 'ticks' => $ticks];
            } elseif ($ticks !== $byDay[count($byDay) - 1]['ticks']) {
                // A change that moved none of this order's times leaves them as they were.
                $byDay[] = ['from' => $period['from'], 'ticks' => $ticks];
            }
        }

        return $byDay;
    }

    /**
     * The order's times on a chart day (none unless it is timed), by the times in force that day.
     *
     * @param  array<string, mixed>  $chart
     * @return list<string>
     */
    private static function ticksOn(array $chart, string $day): array
    {
        if ($chart['kind'] !== 'times') {
            return [];
        }

        return self::periodOn($chart['ticks_by_day'], $day)['ticks'];
    }

    /**
     * Whether one of the order's times is on the chart: the order was written before that time's late mark and was
     * not stopped before its due hour began, and the patient was in, neither discharged before it nor admitted after
     * its late mark. A time whose due hour had begun when the order was stopped stays, so a dose given for it before
     * the stop can still be written up; a time at or after the stop reads stopped until one is written up in it.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function onChart(array $chart, CarbonImmutable $at): bool
    {
        $late = $at->addMinutes($chart['late_after']);

        return $chart['started'] < $late
            && ($chart['stopped'] === null || $at->subMinutes($chart['due_before']) < $chart['stopped'])
            && ($chart['discharged'] === null || $at < $chart['discharged'])
            && ($chart['admitted'] === null || $late > $chart['admitted']);
    }

    /**
     * The times with a cell on a chart day: the order's times on the chart that day, and any time that holds an entry
     * (a cell holding an entry always stays, whatever the stop, discharge or Setup rules say).
     *
     * @param  array<string, mixed>  $chart
     * @return list<string>
     */
    private static function slotsOn(array $chart, string $day): array
    {
        $slots = [];
        foreach (self::ticksOn($chart, $day) as $tick) {
            if (self::onChart($chart, self::atOn($day, $tick))) {
                $slots[] = $tick;
            }
        }
        foreach ($chart['entries'] as $e) {
            if ($e['lane'] === 'cell' && $e['day'] === $day) {
                $slots[] = $e['cell'];
            }
        }
        $slots = array_values(array_unique($slots));
        sort($slots);

        return $slots;
    }

    /**
     * The order's next time after this one: later that day, or the first of a following day.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function nextTickAt(array $chart, string $day, string $slot): ?CarbonImmutable
    {
        $on = $day;
        for ($i = 0; $i < 8; $i++) {
            foreach (self::ticksOn($chart, $on) as $tick) {
                if ($i > 0 || $tick > $slot) {
                    return self::atOn($on, $tick);
                }
            }
            $on = self::nextDay($on);
        }

        return null;
    }

    /**
     * Half the shortest gap between the order's times on that day.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function gapOf(array $chart, string $day): int
    {
        if ($chart['kind'] !== 'times' || ! self::isDay($day)) {
            return self::SHORT_GAP_MINUTES;
        }

        return self::gapFrom(self::ticksOn($chart, $day), self::ticksOn($chart, self::nextDay($day)));
    }

    // ---- Cells ----

    /**
     * One of the order's times on a chart day, with its window and what it says now. A time of a stopped order at or
     * after the stop, holding nothing, reads stopped: it is on the chart only because its due hour had begun.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $others
     * @return array<string, mixed>
     */
    private static function timeCell(array $chart, string $day, string $slot, CarbonImmutable $now, array $others, ?int $viewer): array
    {
        $at = self::atOn($day, $slot);
        $dueFrom = $at->subMinutes($chart['due_before']);
        $lateFrom = $at->addMinutes($chart['late_after']);
        // Asked about until the order's next time falls due; a dose for it may be recorded until then.
        $natural = (self::nextTickAt($chart, $day, $slot) ?? $at->addDay())->subMinutes($chart['due_before']);
        $windowTo = $chart['stopped'] !== null && $chart['stopped'] < $natural ? $chart['stopped'] : $natural;
        $own = array_values(array_filter($chart['entries'], fn (array $e) => $e['lane'] === 'cell' && $e['day'] === $day && $e['cell'] === $slot));

        $chase = null;
        $cover = null;
        $running = false;
        if (self::has($own, ['given'])) {
            $state = 'done';
        } elseif ($own !== []) {
            $state = 'not_given';
        } elseif ($chart['stopped'] !== null && $at >= $chart['stopped']) {
            // Stopped before its time, in its due hour: kept only so a dose given before the stop can be written up in
            // it. No dose was owed at it, so it is never missed and never asked.
            $state = 'stopped';
        } elseif (! $chart['each_time'] && ($cover = self::coverOf($chart, $at, $day, $own)) !== null) {
            $state = 'covered';
            $running = self::runningCover($chart, $at, $windowTo) !== null;
        } elseif (! $chart['each_time'] && ($cover = self::runningCover($chart, $at, $windowTo)) !== null) {
            // The order's next time after a bottle still running (or one that ran through this time's whole window).
            $state = 'covered';
            $running = true;
        } elseif ($chart['stopped'] !== null || ! $chart['open']) {
            $state = $now < $dueFrom ? 'upcoming' : 'missed';
        } else {
            $chase = $natural;
            foreach ($chart['entries'] as $e) {
                // An entry already made for a later time of the same order ends the asking at once; so does one under
                // other times made after this time (an old dose written without a time, filed in none of them).
                $after = $e['lane'] === 'cell' ? self::atOn($e['day'], $e['cell']) > $at : $e['lane'] === 'other' && $e['at'] > $at;
                if ($after && $e['at'] < $chase) {
                    $chase = $e['at'];
                }
            }
            $state = $now < $dueFrom ? 'upcoming' : ($now >= $chase ? 'missed' : ($now < $lateFrom ? 'due' : 'overdue'));
        }

        $cell = [
            'slot' => $slot,
            'at' => self::fmt($at),
            'due_from' => self::fmt($dueFrom),
            'late_from' => self::fmt($lateFrom),
            'reach_from' => self::fmt($at->subMinutes(self::REACH_MINUTES)),
            'window_to' => self::fmt($windowTo),
            'chase_until' => $chase !== null ? self::fmt($chase) : null,
            'state' => $state,
            'doses' => array_map(fn (array $e) => self::doseOut($e, $viewer, $now, $chart), $own),
            'covered_by' => $cover !== null ? ['dose_id' => $cover['id'], 'at' => self::fmt($cover['at']), 'slot' => self::filedSlot($cover), 'slot_on' => self::filedDay($cover)] : null,
            'other_order_dose' => self::otherOrderDose($chart, $at, $day, $others),
        ];
        // Said only when there is something to say, so a medicine's cell reads as it always has.
        if ($running) {
            $cell['running'] = true;
        }
        $open = in_array($state, ['upcoming', 'due', 'overdue'], true) ? self::openBefore($chart, $at) : null;
        if ($open !== null) {
            $cell['open_bottle'] = ['dose_id' => $open['id'], 'at' => self::fmt($open['at'])];
        }

        return $cell;
    }

    /**
     * A STAT's one cell, at the time it was written. Done once given or refused; held, it is still asked about for a
     * day; not recorded, it is due at once, overdue after 30 minutes and asked about for a day.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $others
     * @return array<string, mixed>
     */
    private static function statCell(array $chart, CarbonImmutable $now, array $others, ?int $viewer): array
    {
        $at = $chart['started'];
        $lateFrom = $at->addMinutes($chart['stat_late_after']);
        $end = $at->addMinutes(self::STAT_CHASE_MINUTES);
        $running = $chart['stopped'] === null && $chart['open'];
        $own = array_values(array_filter($chart['entries'], fn (array $e) => $e['lane'] === 'stat'));
        $day = $at->toDateString();

        $chase = null;
        $cover = null;
        if (self::has($own, ['given', 'refused'])) {
            $state = 'done';
        } elseif ($own !== []) {
            $state = 'not_given';
            $chase = $running ? $end : null;
        } elseif (! $chart['each_time'] && ($cover = self::coverOf($chart, $at, $day, $own)) !== null) {
            $state = 'covered';
        } elseif (! $running) {
            $state = $now < $at ? 'upcoming' : 'missed';
        } else {
            $chase = $end;
            $state = $now < $at ? 'upcoming' : ($now >= $end ? 'missed' : ($now < $lateFrom ? 'due' : 'overdue'));
        }

        return [
            'slot' => 'STAT',
            'at' => self::fmt($at),
            'due_from' => self::fmt($at),
            'late_from' => self::fmt($lateFrom),
            'reach_from' => self::fmt($at->subMinutes(self::REACH_MINUTES)),
            'window_to' => self::fmt($chart['stopped'] !== null && $chart['stopped'] < $end ? $chart['stopped'] : $end),
            'chase_until' => $chase !== null ? self::fmt($chase) : null,
            'state' => $state,
            'doses' => array_map(fn (array $e) => self::doseOut($e, $viewer, $now, $chart), $own),
            'covered_by' => $cover !== null ? ['dose_id' => $cover['id'], 'at' => self::fmt($cover['at']), 'slot' => self::filedSlot($cover), 'slot_on' => self::filedDay($cover)] : null,
            'other_order_dose' => self::otherOrderDose($chart, $at, $day, $others),
        ];
    }

    /**
     * The given dose of the same order, not in this cell, that covers it: the nearest within half the order's shortest
     * interval.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $own
     * @return array<string, mixed>|null
     */
    private static function coverOf(array $chart, CarbonImmutable $at, string $day, array $own): ?array
    {
        $gap = self::gapOf($chart, $day) * 60;
        $mine = array_column($own, 'id');
        $best = null;
        foreach ($chart['entries'] as $e) {
            if ($e['status'] !== 'given' || in_array($e['id'], $mine, true)) {
                continue;
            }
            $apart = abs($e['at']->getTimestamp() - $at->getTimestamp());
            if ($apart <= $gap && ($best === null || $apart < $best[0])) {
                $best = [$apart, $e];
            }
        }

        return $best[1] ?? null;
    }

    /**
     * The same medicine given under another order near this time: the nearest given dose within the larger of the two
     * orders' gaps. Shown beside the cell, never changing what it says.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $others
     * @return array{at: string, order_id: int, title: string}|null
     */
    private static function otherOrderDose(array $chart, CarbonImmutable $at, string $day, array $others): ?array
    {
        $gap = self::gapOf($chart, $day);
        $best = null;
        foreach ($others as $other) {
            $limit = max($gap, self::gapOf($other, $day)) * 60;
            foreach ($other['entries'] as $e) {
                $apart = abs($e['at']->getTimestamp() - $at->getTimestamp());
                if ($e['status'] === 'given' && $apart <= $limit && ($best === null || $apart < $best[0])) {
                    $best = [$apart, ['at' => self::fmt($e['at']), 'order_id' => (int) $other['order']->id, 'title' => (string) $other['order']->title]];
                }
            }
        }

        return $best[1] ?? null;
    }

    /**
     * One order's row on a chart day, or null when it has none: an order has a row on each day it ran and each day an
     * entry of it is filed on; a STAT only on its day and the days holding its entries.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $others
     * @return array<string, mixed>|null
     */
    private static function rowOn(array $chart, string $day, CarbonImmutable $now, array $others, ?int $viewer): ?array
    {
        $o = $chart['order'];
        $statDay = $chart['started']->toDateString();
        $filed = array_values(array_filter($chart['entries'], fn (array $e) => $e['day'] === $day));
        $on = $chart['kind'] === 'stat' ? $day === $statDay : self::ranOn($chart, $day);
        if (! $on && $filed === []) {
            return null;
        }
        $cells = [];
        if ($chart['kind'] === 'times') {
            foreach (self::slotsOn($chart, $day) as $slot) {
                $cells[$slot] = self::timeCell($chart, $day, $slot, $now, $others, $viewer);
            }
        }
        $lane = fn (string $which) => array_values(array_map(fn (array $e) => self::doseOut($e, $viewer, $now, $chart), array_filter($filed, fn (array $e) => $e['lane'] === $which)));

        return [
            'order_id' => (int) $o->id,
            'cells' => $cells,
            'stat' => $chart['kind'] === 'stat' && $day === $statDay ? self::statCell($chart, $now, $others, $viewer) : null,
            'prn' => $lane('prn'),
            'other' => $lane('other'),
        ];
    }

    /**
     * Whether the order ran at any moment of that day.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function ranOn(array $chart, string $day): bool
    {
        $start = self::atOn($day, '00:00');

        return $chart['started'] < $start->addDay() && ($chart['stopped'] === null || $chart['stopped'] > $start);
    }

    /**
     * A STAT still waiting for its dose: running, not given or refused, and written less than a day ago. Listed first.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function statWaiting(array $chart, CarbonImmutable $now): bool
    {
        if ($chart['kind'] !== 'stat' || $chart['stopped'] !== null || ! $chart['open'] || $now >= $chart['started']->addMinutes(self::STAT_CHASE_MINUTES)) {
            return false;
        }

        return ! self::has(array_values(array_filter($chart['entries'], fn (array $e) => $e['lane'] === 'stat')), ['given', 'refused']);
    }

    // ---- The Ward view of one stay ----

    /**
     * @param  Collection<int, AdmissionOrder>  $orders
     * @param  Collection<int|string, Collection<int, AdmissionDose>>  $doses
     * @param  Collection<int|string, string>  $last
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    private static function wardBed(Admission $a, Collection $orders, Collection $doses, Collection $last, CarbonImmutable $now, array $settings): array
    {
        $charts = [];
        foreach ($orders as $o) {
            $charts[$o->id] = self::chartOf($o, $a, $doses->get($o->id, collect()), $now, $settings);
        }
        $same = self::sameOf($orders, $charts);
        $today = $now->toDateString();
        $yesterday = self::prevDay($today);
        $tomorrow = self::nextDay($today);
        $lists = ['stat' => [], 'overdue' => [], 'due' => [], 'untimed' => []];
        $next = null;
        $stoppedBottles = [];

        foreach ($orders as $o) {
            $chart = $charts[$o->id];
            if ($chart['stopped'] !== null) {
                // Its doses are no longer asked for, but a bottle of it still running must be taken down.
                foreach (self::openBottles($chart) as $e) {
                    $stoppedBottles[] = [
                        'dose_id' => $e['id'], 'order_id' => (int) $o->id, 'title' => (string) $o->title, 'started_at' => self::fmt($e['at']),
                        'rate' => self::rateNow($e['dose']), 'stopped_at' => self::fmt($chart['stopped']), 'stopped_by' => self::loadedWho($o, 'stopper')['name'] ?? null,
                    ];
                }

                continue;
            }
            $lastGiven = self::moment($last->get($o->id));
            $lastAt = $lastGiven !== null ? self::fmt($lastGiven) : null;
            if ($chart['kind'] === 'stat') {
                $day = $chart['started']->toDateString();
                if ($day !== $today && $day !== $yesterday) {
                    continue;
                }
                $cell = self::statCell($chart, $now, $same[$o->id], null);
                $listed = in_array($cell['state'], ['due', 'overdue'], true)
                    || ($cell['state'] === 'not_given' && $cell['chase_until'] !== null && self::fmt($now) < $cell['chase_until']);
                if ($listed) {
                    $lists['stat'][] = self::wardItem($chart, $cell, $day, $lastAt, $now);
                }
            } elseif ($chart['kind'] === 'times') {
                foreach ([$yesterday, $today, $tomorrow] as $day) {
                    foreach (self::slotsOn($chart, $day) as $slot) {
                        $cell = self::timeCell($chart, $day, $slot, $now, $same[$o->id], null);
                        if ($day !== $tomorrow && in_array($cell['state'], ['due', 'overdue'], true)) {
                            $lists[$cell['state']][] = self::wardItem($chart, $cell, $day, $lastAt, $now);
                        } elseif ($day !== $yesterday && $cell['state'] === 'upcoming' && ($next === null || $cell['at'] < $next)) {
                            $next = $cell['at'];
                        }
                    }
                }
            } elseif ($chart['kind'] === 'unset') {
                $item = [
                    'order_id' => (int) $o->id, 'title' => (string) $o->title, 'frequency' => $o->frequency,
                    'last_given_at' => $lastAt, 'about_next' => self::aboutNext($chart, $lastGiven),
                ];
                // A bottle running: since when (the latest started), and when the ward is asked to check it. Said only
                // while it runs; no next bottle is guessed meanwhile.
                $open = self::openBottles($chart);
                if ($open !== []) {
                    $since = $open[count($open) - 1]['at'];
                    $item['about_next'] = null;
                    $item['running_since'] = self::fmt($since);
                    $item['check_from'] = self::fmt($since->addHours(AdmissionDose::UNENDED_CHECK_HOURS));
                }
                $lists['untimed'][] = $item;
            }
        }
        foreach (['stat', 'overdue', 'due'] as $list) {
            usort($lists[$list], fn (array $x, array $y) => [$x['at'], $x['order_id']] <=> [$y['at'], $y['order_id']]);
        }
        $bed = $lists + ['next' => $next, 'failed' => false];
        // Only a bed that has one says so, so every other bed reads as it always has.
        if ($stoppedBottles !== []) {
            usort($stoppedBottles, fn (array $x, array $y) => [$x['started_at'], $x['dose_id']] <=> [$y['started_at'], $y['dose_id']]);
            $bed['bottles_stopped'] = $stoppedBottles;
        }

        return $bed;
    }

    /** A bottle's rate now: its latest change, or the rate it was started at. Never worked out. */
    private static function rateNow(AdmissionDose $dose): ?string
    {
        $rates = $dose->relationLoaded('rates') ? $dose->getRelation('rates') : null;
        $latest = $rates instanceof Collection ? $rates->sortBy(fn (Model $r) => [(string) self::raw($r, 'changed_at'), (int) $r->getKey()])->last() : null;
        $rate = $latest instanceof Model ? self::text($latest, 'rate') : self::text($dose, 'rate');

        return $rate !== null && $rate !== '' ? $rate : null;
    }

    /**
     * One medicine on the Ward view, from its cell.
     *
     * @param  array<string, mixed>  $chart
     * @param  array<string, mixed>  $cell
     * @return array<string, mixed>
     */
    private static function wardItem(array $chart, array $cell, string $day, ?string $lastAt, CarbonImmutable $now): array
    {
        $o = $chart['order'];
        $held = $cell['state'] === 'not_given' ? end($cell['doses']) : false;

        $item = [
            'order_id' => (int) $o->id,
            'title' => (string) $o->title,
            // Never the dose of one decided at each time: what is due is decided at the bedside.
            'dose' => $chart['each_time'] ? null : $o->dose,
            'route' => $o->route,
            'slot' => $cell['slot'],
            'day' => $day,
            'at' => $cell['at'],
            'due_from' => $cell['due_from'],
            'late_from' => $cell['late_from'],
            'chase_until' => (string) $cell['chase_until'],
            'state' => $cell['state'],
            'dose_each_time' => $chart['each_time'],
            'remarks' => is_array($held) ? $held['remarks'] : null,
            'last_given_at' => $lastAt,
            'other_order_dose' => $cell['other_order_dose'],
            'course_ended_on' => self::courseEnded($chart, $now),
            'ordered_by' => $o->isTelephone() ? self::nameOf($o, 'telephoneDoctor') : self::nameOf($o, 'orderer'),
        ];
        // An earlier bottle of the order still recorded as running: "(the 9:00 AM bottle is still recorded as running:
        // check it)". Said only when there is one.
        if (isset($cell['open_bottle'])) {
            $item['open_bottle'] = $cell['open_bottle'];
        }

        return $item;
    }

    // ---- What is sent ----

    /**
     * One medicine order as the chart shows it.
     *
     * @param  array<string, mixed>  $chart
     * @param  list<array<string, mixed>>  $others
     * @return array<string, mixed>
     */
    private static function orderOut(array $chart, CarbonImmutable $now, array $others): array
    {
        $o = $chart['order'];
        $mine = array_values(array_filter($chart['entries'], fn (array $e) => $e['status'] === 'given'));
        $lastOwn = $mine === [] ? null : $mine[count($mine) - 1];

        // The latest given dose of this medicine over the stay: this order's, or another order's of the same name.
        $last = $lastOwn !== null ? ['entry' => $lastOwn, 'chart' => $chart] : null;
        foreach ($others as $other) {
            foreach ($other['entries'] as $e) {
                if ($e['status'] === 'given' && ($last === null || $e['at'] > $last['entry']['at'])) {
                    $last = ['entry' => $e, 'chart' => $other];
                }
            }
        }

        $dayAgo = $now->subDay();

        return [
            'id' => (int) $o->id,
            'title' => (string) $o->title,
            'dose' => $o->dose,
            'route' => $o->route,
            'frequency' => $o->frequency,
            'instructions' => $o->instructions,
            'started_at' => self::fmt($chart['started']),
            'stopped_at' => $chart['stopped'] !== null ? self::fmt($chart['stopped']) : null,
            // The times in force today, as the row's head shows them.
            'timing' => $chart['kind'],
            'ticks' => self::ticksOn($chart, $now->toDateString()),
            'ticks_from' => $chart['ticks_from'],
            'reason_needed' => self::needsReason($o),
            'first_at' => self::firstAt($chart),
            'last_given' => $last === null ? null : [
                'dose_id' => $last['entry']['id'],
                'at' => self::fmt($last['entry']['at']),
                'by' => self::nameOf($last['entry']['dose'], 'giver'),
                'slot' => self::filedSlot($last['entry']),
                'slot_on' => self::filedDay($last['entry']),
                'order_id' => (int) $last['chart']['order']->id,
                'other_title' => $last['chart'] === $chart ? null : (string) $last['chart']['order']->title,
            ],
            'given_24h' => count(array_filter($mine, fn (array $e) => $e['at'] > $dayAgo && $e['at'] <= $now)),
            'about_next' => self::aboutNext($chart, $lastOwn['at'] ?? null),
            'course_ended_on' => self::courseEnded($chart, $now),
            'planned_stop_on' => self::dayOf(self::raw($o, 'planned_stop_on')),
            'dose_each_time' => $chart['each_time'],
            // As the doctor marked it: given as an infusion (fluid or drug), and insulin (null on an order written before).
            'infusion' => $chart['infusion'],
            'insulin' => self::flag($o, 'insulin'),
            'orderer' => self::whoOf($o, 'orderer'),
            'stopper' => self::whoOf($o, 'stopper'),
            'telephone' => $o->isTelephone() ? [
                'doctor' => self::whoOf($o, 'telephoneDoctor'),
                'confirmed_at' => ($confirmed = self::moment(self::raw($o, 'confirmed_at'))) !== null ? self::fmt($confirmed) : null,
                'confirmer' => self::whoOf($o, 'confirmer'),
            ] : null,
        ];
    }

    /**
     * One entry as the chart shows it.
     *
     * @param  array<string, mixed>  $e
     * @return array<string, mixed>
     */
    private static function doseOut(array $e, ?int $viewer, CarbonImmutable $now, array $chart): array
    {
        $dose = $e['dose'];
        $created = self::moment(self::raw($dose, 'created_at'));
        $by = $dose->given_by !== null ? (int) $dose->given_by : null;
        // The intake a finished bottle was added to, only as read with the chart: never a read of its own here.
        $intake = $dose->relationLoaded('intake') ? $dose->getRelation('intake') : null;
        $intakeId = $intake instanceof Model ? (int) $intake->getKey() : null;
        $today = $now->startOfDay();

        $out = [
            'id' => $e['id'],
            'given_at' => self::fmt($e['at']),
            'status' => $e['status'],
            'remarks' => $dose->remarks,
            'dose_given' => $dose->dose_given,
            'slot' => $e['slot'],
            'slot_on' => $e['slot_on'],
            'placed' => $e['placed'],
            'giver' => self::whoOf($dose, 'giver'),
            'given_by' => $by,
            'created_at' => self::fmt($created ?? $e['at']),
            // The same rule as removing it: one's own entry, made today, while the patient is admitted, and never while
            // an intake entry was made from it.
            'removable' => $viewer !== null && $by === $viewer && $created !== null && $created >= $today && $chart['open'] && $intakeId === null,
        ];
        if ($chart['infusion'] !== null && $e['status'] === 'given') {
            $ended = $e['ended'];
            $endedBy = self::raw($dose, 'ended_by');
            $entered = self::moment(self::raw($dose, 'ended_entered_at'));
            $rates = $dose->relationLoaded('rates') ? $dose->getRelation('rates') : null;
            // Taken back by who recorded it, on the day it was entered, while nothing was added to the intake from it, or
            // only what that person added from it that day, which goes with it (InfusionChart's rule).
            $endRemovable = $ended !== null && $viewer !== null && $endedBy !== null && (int) $endedBy === $viewer && $entered !== null && $entered >= $today
                && ($intakeId === null || ($intake instanceof Model && InfusionChart::intakeGoesWithEnd(self::raw($intake, 'recorded_by'), self::moment(self::raw($intake, 'created_at')), $endedBy, $entered)));
            $out += [
                'rate' => self::text($dose, 'rate'),
                'rates' => $rates instanceof Collection ? $rates->sortBy(fn (Model $r) => [(string) self::raw($r, 'changed_at'), (int) $r->getKey()])->values()->map(function (Model $r) use ($viewer, $today, $chart, $ended) {
                    $at = self::moment(self::raw($r, 'changed_at'));
                    $made = self::moment(self::raw($r, 'created_at'));
                    $maker = self::raw($r, 'changed_by');

                    return [
                        'id' => (int) $r->getKey(), 'at' => $at !== null ? self::fmt($at) : null, 'rate' => self::text($r, 'rate'), 'by' => self::loadedWho($r, 'changer'),
                        'removable' => $viewer !== null && $maker !== null && (int) $maker === $viewer && $made !== null && $made >= $today && $chart['open'] && $ended === null,
                    ];
                })->all() : [],
                'ended_at' => $ended !== null ? self::fmt($ended) : null,
                'ender' => self::loadedWho($dose, 'ender'),
                'volume_ml' => self::raw($dose, 'volume_ml') !== null ? (int) self::raw($dose, 'volume_ml') : null,
                'intake_id' => $intakeId,
                'end_removable' => $endRemovable,
                // Taking it back takes that intake entry too: the screen asks first.
                'end_takes_intake' => $endRemovable && $intakeId !== null,
                // Added later, once: the patient admitted, or a bottle that ended by the discharge.
                'intake_addable' => $ended !== null && $intakeId === null && ($chart['open'] || ($chart['discharged'] !== null && $ended <= $chart['discharged'])),
            ];
        }
        $vital = self::raw($dose, 'admission_vital_id');
        if ($vital !== null) {
            $out['vital_id'] = (int) $vital;
        }

        return $out;
    }

    /**
     * The order's first cell: the first of its times on the chart from the day it was written, or a STAT's own time.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function firstAt(array $chart): ?string
    {
        if ($chart['kind'] === 'stat') {
            return self::fmt($chart['started']);
        }
        if ($chart['kind'] !== 'times') {
            return null;
        }
        $day = $chart['started']->toDateString();
        for ($i = 0; $i < 8; $i++) {
            foreach (self::ticksOn($chart, $day) as $tick) {
                $at = self::atOn($day, $tick);
                if (self::onChart($chart, $at)) {
                    return self::fmt($at);
                }
            }
            $day = self::nextDay($day);
        }

        return null;
    }

    /**
     * For a medicine with no set times written as "every N hours": about when the next dose would be, N hours after
     * the last given (or after it was written). Shown only; never due.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function aboutNext(array $chart, ?CarbonImmutable $lastGiven): ?string
    {
        if ($chart['kind'] !== 'unset') {
            return null;
        }
        $hours = self::hourly(self::text($chart['order'], 'frequency'));

        return $hours === null ? null : self::fmt(($lastGiven ?? $chart['started'])->addHours($hours));
    }

    /**
     * The planned last day of a course, once it has gone by and the order still runs.
     *
     * @param  array<string, mixed>  $chart
     */
    private static function courseEnded(array $chart, CarbonImmutable $now): ?string
    {
        $planned = self::dayOf(self::raw($chart['order'], 'planned_stop_on'));

        return $planned !== null && $planned < $now->toDateString() && $chart['stopped'] === null ? $planned : null;
    }

    /**
     * For each order, the charts of the other orders of the same medicine.
     *
     * @param  Collection<int, AdmissionOrder>  $orders
     * @param  array<int, array<string, mixed>>  $charts
     * @return array<int, list<array<string, mixed>>>
     */
    private static function sameOf(Collection $orders, array $charts): array
    {
        $same = [];
        foreach ($orders as $o) {
            $same[$o->id] = [];
            foreach ($orders as $other) {
                if (self::sameMedicine($o, $other)) {
                    $same[$o->id][] = $charts[$other->id];
                }
            }
        }

        return $same;
    }

    /** @param array<string, mixed> $e */
    private static function filedSlot(array $e): ?string
    {
        return $e['lane'] === 'other' ? null : $e['cell'];
    }

    /** @param array<string, mixed> $e */
    private static function filedDay(array $e): ?string
    {
        return $e['lane'] === 'other' ? null : $e['day'];
    }

    /**
     * @param  list<array<string, mixed>>  $entries
     * @param  list<string>  $statuses
     */
    private static function has(array $entries, array $statuses): bool
    {
        foreach ($entries as $e) {
            if (in_array($e['status'], $statuses, true)) {
                return true;
            }
        }

        return false;
    }

    // ---- Small helpers that never throw ----

    /** @return array{id: int, name: string}|null */
    private static function whoOf(Model $model, string $relation): ?array
    {
        try {
            $person = $model->{$relation};
        } catch (Throwable) {
            return null;
        }

        return $person instanceof Model ? ['id' => (int) $person->getKey(), 'name' => (string) $person->getAttribute('name')] : null;
    }

    private static function nameOf(Model $model, string $relation): ?string
    {
        return self::whoOf($model, $relation)['name'] ?? null;
    }

    /**
     * Who a relation names, only when it was read with the model: never a read of its own, which would be one query an
     * entry on the Ward view and To do.
     *
     * @return array{id: int, name: string}|null
     */
    private static function loadedWho(Model $model, string $relation): ?array
    {
        return $model->relationLoaded($relation) ? self::whoOf($model, $relation) : null;
    }

    /** A stored value as it is, before any cast. */
    private static function raw(Model $model, string $key): mixed
    {
        return $model->getAttributes()[$key] ?? null;
    }

    private static function text(Model $model, string $key): ?string
    {
        $value = self::raw($model, $key);

        return is_scalar($value) ? (string) $value : null;
    }

    /** A yes/no column as stored: true, false, or null when it was never said. */
    private static function flag(Model $model, string $key): ?bool
    {
        $value = self::raw($model, $key);

        return $value === null ? null : in_array($value, [true, 1, '1', 'true'], true);
    }

    /** A moment from a stored value, or null when there is none or it cannot be read. */
    private static function moment(mixed $value): ?CarbonImmutable
    {
        if ($value instanceof DateTimeInterface) {
            return CarbonImmutable::instance($value);
        }
        if (! is_string($value) || preg_match('/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?/', $value, $m) !== 1 || ! self::isDay($m[1])) {
            return null;
        }
        $time = isset($m[2]) && self::isTime($m[2]) ? $m[2] : '00:00';
        $at = self::atOn($m[1], $time);

        return isset($m[3]) && (int) $m[3] < 60 ? $at->addSeconds((int) $m[3]) : $at;
    }

    /** The day of a stored date or moment, as "Y-m-d", or null. */
    private static function dayOf(mixed $value): ?string
    {
        if ($value instanceof DateTimeInterface) {
            return $value->format('Y-m-d');
        }

        return is_string($value) && preg_match('/^(\d{4}-\d{2}-\d{2})/', $value, $m) === 1 && self::isDay($m[1]) ? $m[1] : null;
    }

    private static function immutable(CarbonInterface|DateTimeInterface $at): CarbonImmutable
    {
        return CarbonImmutable::instance($at);
    }

    private static function fmt(CarbonImmutable $at): string
    {
        return $at->format('Y-m-d H:i');
    }

    /** A chart time on a day. Both are checked before they reach here; anything else reads as the start of 1970. */
    private static function atOn(string $day, string $time): CarbonImmutable
    {
        try {
            return CarbonImmutable::createFromFormat('!Y-m-d H:i', "{$day} {$time}") ?? CarbonImmutable::createFromTimestamp(0, date_default_timezone_get());
        } catch (Throwable) {
            return CarbonImmutable::createFromTimestamp(0, date_default_timezone_get());
        }
    }

    private static function nextDay(string $day): string
    {
        return self::atOn($day, '00:00')->addDay()->toDateString();
    }

    private static function prevDay(string $day): string
    {
        return self::atOn($day, '00:00')->subDay()->toDateString();
    }

    /**
     * Each day from..to, oldest first.
     *
     * @return list<string>
     */
    private static function daysBetween(string $from, string $to): array
    {
        if (! self::isDay($from) || ! self::isDay($to) || $from > $to) {
            return [];
        }
        $days = [];
        for ($day = $from; $day <= $to && count($days) < 3700; $day = self::nextDay($day)) {
            $days[] = $day;
        }

        return $days;
    }

    public static function isTime(string $time): bool
    {
        return preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) === 1;
    }

    public static function isDay(string $day): bool
    {
        return preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $day, $m) === 1 && checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }

    private static function minutesOf(string $time): int
    {
        return (int) substr($time, 0, 2) * 60 + (int) substr($time, 3, 2);
    }

    /** @param array<string, mixed> $settings */
    private static function minutesSetting(array $settings, string $key): int
    {
        $value = $settings[$key] ?? null;

        return is_int($value) && $value >= 0 && $value <= 720 ? $value : self::DEFAULTS[$key];
    }

    /**
     * @param  array<int, string>  $times
     * @return list<string>
     */
    private static function sorted(array $times): array
    {
        $times = array_values($times);
        sort($times);

        return $times;
    }

    private static function reportQuietly(Throwable $e): void
    {
        try {
            report($e);
        } catch (Throwable) {
            // Nothing more can be done: the reader still answers with its fallback.
        }
    }
}
