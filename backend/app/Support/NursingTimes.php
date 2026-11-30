<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\Setting;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Throwable;

/**
 * The ward's nursing times: when the handovers are, how long before each one its line opens and how long after it a
 * handover is still written for it, when one not taken turns urgent, how often the vitals and the fall-risk score fall
 * due, and when the fluid day starts. Changed in Setup (the settings group ipd_nursing) by those who change the
 * medicine times; the owner's answers of 30 Nov 2026 are the defaults.
 *
 * The settings are read once for each request that needs them, by settings(), and passed along: never kept between
 * requests. Every time here is the server's, in its own time zone, compared in PHP, never by the database's clock.
 *
 * A handover's window is [T − opens, T + write): at T − opens it is in, at T + write it is out. Each note keeps the
 * handover it was marked for, so a change of the times moves nothing already marked; what is still to be taken goes by
 * the times in force.
 */
final class NursingTimes
{
    /** The owner's answers: handovers at 8 AM and 8 PM, vitals every 4 hours, fall risk daily, the fluid day from 8 AM. */
    public const DEFAULTS = [
        'handover_times' => ['08:00', '20:00'],
        'handover_opens_minutes' => 60,
        'handover_write_minutes' => 120,
        'handover_take_urgent_minutes' => 30,
        'vitals_hours' => 4,
        'fall_risk_hours' => 24,
        'fall_risk_first_hours' => 2,
        'fluid_day_starts' => '08:00',
    ];

    /**
     * A stay is asked for its handovers once it has been entered this long: a nurse's To do stays empty right after she
     * admits, and a patient admitted at 7:40 PM is still asked for at the 8 PM handover, from 8:10 PM.
     */
    public const ENTERED_GRACE_MINUTES = 30;

    /** A handover ticked on a new note that reaches the server this long after its window closed is still filed for it. */
    public const MARK_GRACE_MINUTES = 5;

    /** Taken is offered from this long before the handover's time (or from its marking, if later), for a nurse who comes early. */
    public const TAKE_EARLY_MINUTES = 30;

    /** The range each number may be saved in; one outside it is read as the default. */
    private const LIMITS = [
        'handover_opens_minutes' => [0, 240],
        'handover_write_minutes' => [30, 360],
        'handover_take_urgent_minutes' => [0, 240],
        'vitals_hours' => [1, 24],
        'fall_risk_hours' => [1, 168],
        'fall_risk_first_hours' => [1, 48],
    ];

    /**
     * The settings in force. Anything that cannot be read, or that was saved out of its range, is the default: a
     * reminder is never lost because a setting could not be read.
     *
     * @return array<string, mixed>
     */
    public static function settings(): array
    {
        try {
            $stored = Setting::find('ipd_nursing')?->value;
        } catch (Throwable $e) {
            self::reportQuietly($e);
            $stored = null;
        }

        return self::settingsFrom(is_array($stored) ? $stored : []);
    }

    /**
     * The settings from a stored value, each part checked on its own. The handover times are taken only as a whole and
     * only when they pass timesProblem() with the numbers taken; they are kept sorted. The fluid day is fixed in this
     * release: a saved change would total every past day again.
     *
     * @param  array<string, mixed>  $stored
     * @return array<string, mixed>
     */
    public static function settingsFrom(array $stored): array
    {
        $settings = self::DEFAULTS;
        foreach (self::LIMITS as $key => [$least, $most]) {
            $value = $stored[$key] ?? null;
            if (is_string($value) && ctype_digit($value)) {
                $value = (int) $value;
            }
            if (is_int($value) && $value >= $least && $value <= $most) {
                $settings[$key] = $value;
            }
        }
        $times = $stored['handover_times'] ?? null;
        if (is_array($times) && self::timesProblem($times, $settings['handover_opens_minutes'], $settings['handover_write_minutes']) === null) {
            $settings['handover_times'] = self::sortedTimes($times);
        }
        $settings['fluid_day_starts'] = self::DEFAULTS['fluid_day_starts'];

        return $settings;
    }

    /**
     * What is wrong with a list of handover times, in words, or null when nothing is: none at all, one not written
     * HH:mm, one given twice, or two that follow each other (around the clock) closer than a window's length (opens +
     * write minutes), whose windows would overlap and leave a mark two handovers to be filed under.
     *
     * @param  array<int|string, mixed>  $times
     */
    public static function timesProblem(array $times, int $opens, int $write): ?string
    {
        if ($times === []) {
            return 'Give at least one handover time.';
        }
        foreach ($times as $time) {
            if (! is_string($time) || preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) !== 1) {
                return 'Write each handover time as HH:mm, for example 08:00.';
            }
        }
        $sorted = self::sortedTimes($times);
        if (count($sorted) !== count($times)) {
            $twice = collect($times)->duplicates()->first();

            return self::spoken(self::at(CarbonImmutable::today(), (string) $twice)).' is given twice.';
        }
        $minutes = array_map(fn (string $time) => self::minutesOf($time), $sorted);
        $length = $opens + $write;
        foreach ($minutes as $i => $minute) {
            $next = $minutes[$i + 1] ?? $minutes[0] + 1440;
            if ($next - $minute < $length) {
                $day = CarbonImmutable::today();
                $first = self::spoken(self::at($day, $sorted[$i]));
                $second = self::spoken(self::at($day, $sorted[$i + 1] ?? $sorted[0]));
                $apart = self::span($length);

                return count($sorted) === 1
                    ? "One handover a day needs a window of {$apart} or less."
                    : "The handovers at {$first} and {$second} are too close: their reminders would overlap. Keep them at least {$apart} apart.";
            }
        }

        return null;
    }

    /**
     * Handover times as they are kept: each once, earliest first.
     *
     * @param  array<int|string, mixed>  $times
     * @return list<string>
     */
    public static function sortedTimes(array $times): array
    {
        $kept = array_values(array_unique(array_map('strval', $times)));
        sort($kept, SORT_STRING);

        return $kept;
    }

    /**
     * The handover whose window holds this moment: its time T, with T − opens ≤ $at < T + write. Null outside every
     * window. With a grace, a moment less than that many minutes after a window closed is filed under that window's
     * handover, when no window holds it (a mark ticked at 9:59 PM that reaches the server at 10:00:20 PM).
     */
    public static function handoverFor(CarbonInterface $at, array $settings, int $graceMinutes = 0): ?CarbonImmutable
    {
        $at = CarbonImmutable::instance($at);
        $opens = self::number($settings, 'handover_opens_minutes');
        $write = self::number($settings, 'handover_write_minutes');
        $holds = fn (CarbonImmutable $t) => $t->subMinutes($opens)->lte($at) && $at->lt($t->addMinutes($write));
        $found = self::nearest($at, array_filter(self::timesAround($at, $settings), $holds));
        if ($found === null && $graceMinutes > 0) {
            $closed = fn (CarbonImmutable $t) => $t->addMinutes($write)->lte($at) && $at->lt($t->addMinutes($write + $graceMinutes));
            $found = self::nearest($at, array_filter(self::timesAround($at, $settings), $closed));
        }

        return $found;
    }

    /**
     * Until when a handover marked for this time is to be taken: the opening of the first handover line after it, by
     * the times in force now. For the 8 PM handover, 7 AM the next morning; for one marked at another time (3:10 PM),
     * the opening of the next handover's line (7 PM).
     */
    public static function takeUntil(CarbonInterface $handoverFor, array $settings): CarbonImmutable
    {
        $for = CarbonImmutable::instance($handoverFor);
        $opens = self::number($settings, 'handover_opens_minutes');
        $next = null;
        foreach ([0, 1, 2] as $days) {
            foreach (self::times($settings) as $time) {
                $line = self::at($for->addDays($days), $time)->subMinutes($opens);
                if ($line->gt($for) && ($next === null || $line->lt($next))) {
                    $next = $line;
                }
            }
        }

        return $next ?? $for->addDay();
    }

    /**
     * The handover whose line is open now: its time, when the line opened, until when it is written, and when the next
     * handover's line opens (until when its notes are to be taken). Null outside every window.
     *
     * @return array{at: CarbonImmutable, opens_at: CarbonImmutable, write_until: CarbonImmutable, next_opens_at: CarbonImmutable}|null
     */
    public static function current(CarbonInterface $now, array $settings): ?array
    {
        $at = self::handoverFor($now, $settings);
        if ($at === null) {
            return null;
        }

        return [
            'at' => $at,
            'opens_at' => $at->subMinutes(self::number($settings, 'handover_opens_minutes')),
            'write_until' => $at->addMinutes(self::number($settings, 'handover_write_minutes')),
            'next_opens_at' => self::takeUntil($at, $settings),
        ];
    }

    /** When the fluid day starts, "HH:mm": 08:00, fixed in this release. */
    public static function fluidDayStart(array $settings): string
    {
        $start = $settings['fluid_day_starts'] ?? null;

        return is_string($start) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $start) === 1 ? $start : self::DEFAULTS['fluid_day_starts'];
    }

    /**
     * Whether a stay has been entered long enough to be asked for its handovers (ENTERED_GRACE_MINUTES), counted from
     * when it was entered, not from the admission time a back-dated stay was given.
     */
    public static function enteredLongEnough(Admission $admission, CarbonInterface $now): bool
    {
        $entered = $admission->created_at ?? $admission->admitted_at;

        return $entered !== null && CarbonImmutable::instance($entered)->addMinutes(self::ENTERED_GRACE_MINUTES)->lte($now);
    }

    /**
     * Whether this person may take this handover now: the rule for the Taken button and its endpoint, which the "to
     * take" line also applies. A nursing note marked as a handover; a login that works on the ward (charts and does
     * not approve IPD work, the nurses by default); never the note's own author; from TAKE_EARLY_MINUTES before the
     * handover (or from its marking, if later) until takeUntil(); not taken yet, or taken by this person and changed
     * since, to say she read it again. The To do "to take" line lists a note only when this is true and now is at or
     * after handover_for: its rows start at the handover's time, while Taken shows from TAKE_EARLY_MINUTES before it,
     * for a nurse who comes early. For a handover at another time or for a bed move, handover_for is the marking, so
     * the two start together. Whether the stay is still admitted is the caller's to check. Read from the whole note
     * (its fingerprint is compared).
     */
    public static function toTake(AdmissionNote $note, User $user, CarbonInterface $now, array $settings): bool
    {
        if ($note->kind !== 'nursing' || $note->handover_for === null || ! $user->onWard() || (int) $note->created_by === (int) $user->id) {
            return false;
        }
        $for = CarbonImmutable::instance($note->handover_for);
        $from = $for->subMinutes(self::TAKE_EARLY_MINUTES);
        if ($note->handover_at !== null && CarbonImmutable::instance($note->handover_at)->gt($from)) {
            $from = CarbonImmutable::instance($note->handover_at);
        }
        $now = CarbonImmutable::instance($now);
        if ($now->lt($from) || ! $now->lt(self::takeUntil($for, $settings))) {
            return false;
        }
        if ($note->taken_at === null) {
            return true;
        }

        return (int) $note->taken_by === (int) $user->id && $note->taken_mark !== $note->fingerprint();
    }

    /** The handover windows in words, as a refusal names them: "7 to 10 AM and 7 to 10 PM". */
    public static function windowsInWords(array $settings): string
    {
        $day = CarbonImmutable::today();
        $windows = array_map(function (string $time) use ($day, $settings) {
            $t = self::at($day, $time);
            $from = $t->subMinutes(self::number($settings, 'handover_opens_minutes'));
            $to = $t->addMinutes(self::number($settings, 'handover_write_minutes'));
            $together = $from->format('A') === $to->format('A') && $from->toDateString() === $to->toDateString();

            return $together ? self::spoken($from, false).' to '.self::spoken($to) : self::spoken($from).' to '.self::spoken($to);
        }, self::times($settings));
        $last = array_pop($windows);

        return $windows === [] ? (string) $last : implode(', ', $windows).' and '.$last;
    }

    // ---- Helpers ----

    /**
     * The handover times in force, on the days around a moment: the day before, the day and the day after, enough for
     * any window that crosses midnight.
     *
     * @return list<CarbonImmutable>
     */
    private static function timesAround(CarbonImmutable $at, array $settings): array
    {
        $around = [];
        foreach ([-1, 0, 1] as $days) {
            foreach (self::times($settings) as $time) {
                $around[] = self::at($at->addDays($days), $time);
            }
        }

        return $around;
    }

    /**
     * Of these handover times, the one nearest the moment (the later of two as near). Null when there are none.
     *
     * @param  array<int, CarbonImmutable>  $times
     */
    private static function nearest(CarbonImmutable $at, array $times): ?CarbonImmutable
    {
        $best = null;
        foreach ($times as $t) {
            $off = abs($t->getTimestamp() - $at->getTimestamp());
            if ($best === null || $off < $best[0] || ($off === $best[0] && $t->gt($best[1]))) {
                $best = [$off, $t];
            }
        }

        return $best[1] ?? null;
    }

    /**
     * The handover times of the settings, each a valid HH:mm, earliest first; the defaults when none is.
     *
     * @return list<string>
     */
    private static function times(array $settings): array
    {
        $times = array_values(array_filter((array) ($settings['handover_times'] ?? []), fn ($t) => is_string($t) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t) === 1));

        return $times === [] ? self::DEFAULTS['handover_times'] : self::sortedTimes($times);
    }

    /** A number of the settings, or its default. */
    private static function number(array $settings, string $key): int
    {
        $value = $settings[$key] ?? null;

        return is_int($value) ? $value : (int) self::DEFAULTS[$key];
    }

    /** This day at "HH:mm", in the server's time zone. */
    private static function at(CarbonInterface $day, string $time): CarbonImmutable
    {
        [$hours, $minutes] = array_map('intval', explode(':', $time));

        return CarbonImmutable::instance($day)->setTime($hours, $minutes, 0, 0);
    }

    private static function minutesOf(string $time): int
    {
        [$hours, $minutes] = array_map('intval', explode(':', $time));

        return $hours * 60 + $minutes;
    }

    /** "7 PM", "7:30 AM", or "7" without its AM or PM. */
    private static function spoken(CarbonImmutable $t, bool $meridiem = true): string
    {
        $hours = (int) $t->format('G');
        $minutes = (int) $t->format('i');
        $text = ($hours % 12 ?: 12).($minutes ? ':'.str_pad((string) $minutes, 2, '0', STR_PAD_LEFT) : '');

        return $meridiem ? $text.($hours < 12 ? ' AM' : ' PM') : $text;
    }

    /** "3 hours", "2 hours 30 minutes". */
    private static function span(int $minutes): string
    {
        $hours = intdiv($minutes, 60);
        $rest = $minutes % 60;

        return implode(' ', array_filter([$hours ? $hours.($hours === 1 ? ' hour' : ' hours') : null, $rest ? $rest.($rest === 1 ? ' minute' : ' minutes') : null])) ?: '0 minutes';
    }

    private static function reportQuietly(Throwable $e): void
    {
        try {
            report($e);
        } catch (Throwable) {
            // The defaults still stand.
        }
    }
}
