<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\User;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;
use Throwable;

/**
 * Records one dose, written once for the medicine chart (storeDose) and the sugar round's insulin: the body of
 * storeDose's database step. The caller reads the settings and the ids of the other orders of the same medicine before
 * its step, and passes them in; inside the step the first statement is the lock of those order rows, in id order
 * (never the case), so nothing is read before it: on the live database the first plain read of a step fixes what its
 * later plain reads see, and a dose saved by another nurse while this one waited on the lock would otherwise be unseen.
 * Call it inside the caller's database step. A refusal is keyed under $prefix ("insulin." on the sugar round),
 * confirm_repeat at the top level.
 *
 * A dose of an order given as an infusion is a bottle: it may carry the rate it was started at (never filled in for
 * the nurse) and, for a medicine run in, when it finished, so "given 10:00, finished 10:30" is one entry. A bottle is
 * not started while another of the same medicine is still recorded as running, nor in a time that already had its
 * bottle, unless the nurse says so: a replacement, or a second line.
 */
final class DoseWriter
{
    /** The amount of a dose decided at each time, as it is written: a number and a unit ("8 units", "2.5 ml"). */
    private const AMOUNT = '/^(?!0+(\.0+)? )\d{1,5}(\.\d{1,2})? (units|ml|mg|mcg|g)$/';

    /** A bottle's rate as it is set: a number and its unit, "100 ml/hr" or "20 drops/min". */
    public const RATE = '/^(?!0+(\.0+)? )\d{1,4}(\.\d{1,2})? (ml\/hr|drops\/min)$/';

    /** How a rate that cannot be read is answered. */
    public const RATE_WORDS = 'Write the rate as a number and ml/hr or drops/min, for example 100 ml/hr.';

    /** "Not given" because the sugar was in range: only for an insulin whose dose is decided at each time, or one given as needed. */
    public const NOT_NEEDED = 'Not needed (sugar in range)';

    /**
     * @param  array<string, mixed>  $data  as storeDose validates it
     * @param  list<int>  $sameIds  the other orders of the same medicine in this stay, read before the step
     * @param  array<string, mixed>  $settings  DoseSlots::settings(), read before the step
     * @param  ?int  $vitalId  the sugar reading an insulin dose was decided on
     */
    public static function record(Admission $admission, AdmissionOrder $order, User $by, array $data, array $sameIds, array $settings, ?int $vitalId = null, string $prefix = ''): AdmissionDose
    {
        return self::recordAfter($admission, $order, $by, $data, $sameIds, $settings, fn () => $vitalId, $prefix);
    }

    /**
     * As record(), with the reading the dose was decided on written between the checks and the dose: the sugar round's
     * order (the lock, the checks, the reading, the dose). `$reading` returns the reading's id, or null.
     *
     * @param  array<string, mixed>  $data
     * @param  list<int>  $sameIds
     * @param  array<string, mixed>  $settings
     * @param  callable(): ?int  $reading
     */
    public static function recordAfter(Admission $admission, AdmissionOrder $order, User $by, array $data, array $sameIds, array $settings, callable $reading, string $prefix = ''): AdmissionDose
    {
        // Held while the checks are made, in order, so two taps on one cell cannot both pass them. Order rows only, and
        // first of all: nothing of the step is read before it.
        $locked = AdmissionOrder::whereIn('id', [$order->id, ...$sameIds])->orderBy('id')->lockForUpdate()->get();
        $o = $locked->firstWhere('id', $order->id);
        abort_unless($o !== null && $o->admission_id === $admission->id, 404);
        $refuse = fn (string $key, string $words) => ValidationException::withMessages([$key === 'confirm_repeat' ? $key : $prefix.$key => $words]);
        if ($o->kind !== 'medicine') {
            throw $refuse('order', 'Only a medicine order has doses to record.');
        }
        $locked->load('doses.giver:id,name');
        $others = $locked->filter(fn (AdmissionOrder $other) => DoseSlots::sameMedicine($o, $other))->values();

        $now = now()->startOfMinute();
        $sent = isset($data['given_at']) ? Carbon::parse($data['given_at']) : null;
        $amount = self::amountGiven($o, $data, $refuse);
        $rate = self::rateOf($o, $data, $refuse);
        if ($data['status'] === 'given' && DoseSlots::needsReason($o) && blank($data['remarks'] ?? null)) {
            throw $refuse('remarks', 'Say why it was given.');
        }
        if ($data['status'] !== 'given' && trim((string) ($data['remarks'] ?? '')) === self::NOT_NEEDED && ! self::mayBeNotNeeded($o)) {
            throw $refuse('remarks', 'Not needed (sugar in range) is for an insulin whose dose is decided at each time, or one given as needed. A fixed dose held for a low sugar is "Doctor said hold", with the reading in the note.');
        }
        [$slot, $slotOn, $cell, $at] = self::doseCell($o, $data, $sent, $now, $admission, $settings, $others, $refuse);
        $ended = self::endOf($o, $data, $at, $refuse);
        if ($data['status'] === 'given' && ($data['confirm_repeat'] ?? false) !== true) {
            self::mustNotRepeat($o, $slot, $slotOn, $cell, $at, $now, $admission, $settings, $others, $prefix);
        }

        $vitalId = $reading();
        // The nursing chart's columns only when they hold something: a database a release behind still takes the dose.
        $fields = array_filter([
            'rate' => $rate, 'ended_at' => $ended, 'ended_by' => $ended !== null ? $by->id : null,
            'ended_entered_at' => $ended !== null ? now() : null, 'admission_vital_id' => $vitalId,
        ], fn ($value) => $value !== null);

        return $o->doses()->create([
            'given_at' => $at, 'status' => $data['status'], 'remarks' => $data['remarks'] ?? null,
            'slot' => $slot, 'slot_on' => $slotOn, 'dose_given' => $amount, 'given_by' => $by->id,
        ] + $fields);
    }

    /**
     * Whether "Not needed (sugar in range)" may be written for this order: an insulin whose dose is decided at each time
     * (or an older such order with the insulin mark left empty, the owner's answer 6; never one the doctor marked not
     * insulin, such as heparin by APTT), or an insulin given as needed. Never a fixed dose.
     */
    private static function mayBeNotNeeded(AdmissionOrder $o): bool
    {
        return ($o->dose_each_time === true && $o->insulin !== false) || (DoseSlots::isPrn($o) && $o->insulin === true);
    }

    /**
     * The amount written for a dose decided at each time, which a given dose of such a medicine must have. Never for
     * any other dose.
     *
     * @param  array<string, mixed>  $data
     */
    private static function amountGiven(AdmissionOrder $o, array $data, callable $refuse): ?string
    {
        $amount = trim((string) ($data['dose_given'] ?? ''));
        if ($o->dose_each_time === true && $data['status'] === 'given') {
            if ($amount === '') {
                throw $refuse('dose_given', 'Enter the amount given. If this page has no box for it, refresh the page.');
            }
            if (preg_match(self::AMOUNT, $amount) !== 1) {
                throw $refuse('dose_given', 'Write the amount as a number and one of: units, ml, mg, mcg, g.');
            }

            return $amount;
        }
        if ($amount !== '') {
            throw $refuse('dose_given', 'An amount is written only when the dose is decided at each time and it was given.');
        }

        return null;
    }

    /**
     * The rate a bottle was started at, as the nurse set it: only on a bottle given of an order given as an infusion.
     * Never filled in, never worked out.
     *
     * @param  array<string, mixed>  $data
     */
    private static function rateOf(AdmissionOrder $o, array $data, callable $refuse): ?string
    {
        $rate = trim((string) ($data['rate'] ?? ''));
        if ($rate === '') {
            return null;
        }
        if (! in_array($o->infusion, AdmissionOrder::INFUSIONS, true) || $data['status'] !== 'given') {
            throw $refuse('rate', 'A rate is written only when a bottle of an order given as an infusion is started.');
        }
        if (preg_match(self::RATE, $rate) !== 1) {
            throw $refuse('rate', self::RATE_WORDS);
        }

        return $rate;
    }

    /**
     * When a medicine run in finished, given with its start in one entry: from its start to the server's now. Never for
     * a bottle of fluid, which is finished with Finished.
     *
     * @param  array<string, mixed>  $data
     */
    private static function endOf(AdmissionOrder $o, array $data, Carbon $at, callable $refuse): ?Carbon
    {
        if (blank($data['ended_at'] ?? null)) {
            return null;
        }
        if ($o->infusion !== 'drug' || $data['status'] !== 'given') {
            throw $refuse('ended_at', $o->infusion === 'fluid' ? 'A bottle of fluid is ended with Finished once it has run.' : 'Only a medicine run in is given and finished in one entry.');
        }
        $ended = Carbon::parse($data['ended_at']);
        if ($ended->lt($at)) {
            throw $refuse('ended_at', 'It cannot have finished before it was started at '.$at->format('g:i A').'.');
        }

        return $ended;
    }

    /**
     * Where a dose is filed and the time it carries: the cell it was sent for, whose window the time must fall in, or,
     * sent without a time on the chart, any time of the stay as before. A stopped medicine takes only a dose given
     * before the stop, written with the time it was given in its cell: a time whose due hour had begun by the stop.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, mixed>  $settings
     * @param  Collection<int, AdmissionOrder>  $others
     * @return array{0: ?string, 1: ?string, 2: ?array<string, mixed>, 3: Carbon}
     */
    private static function doseCell(AdmissionOrder $o, array $data, ?Carbon $sent, Carbon $now, Admission $admission, array $settings, $others, callable $refuse): array
    {
        $slot = $data['slot'] ?? null;
        // To the minute, as DoseSlots reads it and every screen shows it.
        $stopped = $o->stopped_at?->copy()->startOfMinute();
        if ($slot === null) {
            if ($stopped) {
                throw $refuse('order', 'This medicine was stopped. It cannot be given.');
            }

            return [null, null, null, $sent ?? $now];
        }
        if ($stopped) {
            if ($sent === null) {
                throw $refuse('given_at', 'This medicine was stopped at '.$stopped->format('g:i A').'. Enter the time the dose was given, before it was stopped.');
            }
            if ($sent->gt($stopped)) {
                throw $refuse('given_at', 'This medicine was stopped at '.$stopped->format('g:i A').'; a dose after that cannot be recorded here.');
            }
        }
        $at = $sent ?? $now;
        $day = match ($slot) {
            'PRN' => $at->toDateString(),
            'STAT' => $o->started_at?->toDateString() ?? $at->toDateString(),
            default => $data['slot_on'] ?? null,
        };
        // A time on the chart is a time on one day of it; the screens read the refusal on the slot.
        if (! is_string($day) || ! DoseSlots::isDay($day)) {
            throw $refuse('slot', 'Choose the day of this dose on the medicine chart.');
        }

        try {
            $cell = DoseSlots::cell($o, $slot, $day, $admission, $now, $settings, $others);
        } catch (Throwable $e) {
            report($e);
            throw $refuse('slot', 'This dose could not be placed on the chart. Record it with the time it was given.');
        }
        if ($cell === null) {
            throw $refuse('slot', match ($slot) {
                'PRN' => 'This medicine is not given as needed: record it at one of its times.',
                'STAT' => 'This medicine is not a STAT order: record it at one of its times.',
                default => 'This medicine is not charted at '.self::clock($slot).' on '.Carbon::parse($day)->format('j M').'.',
            });
        }
        if ($slot === 'PRN') {
            return ['PRN', $day, $cell, $at];
        }

        $label = self::cellLabel($cell);
        $reach = Carbon::parse($cell['reach_from']);
        $until = Carbon::parse($cell['window_to']);
        // A time whose due hour had begun when the medicine was stopped still takes the dose given for it before then.
        if ($stopped && Carbon::parse($cell['due_from'])->gte($stopped)) {
            throw $refuse('slot', 'This medicine was stopped at '.$stopped->format('g:i A').', before '.$label.'.');
        }
        if ($sent === null) {
            if ($now->lt($reach)) {
                $when = self::clock($reach->format('H:i')).($reach->toDateString() === $now->toDateString() ? '' : ' on '.$reach->format('j M'));
                throw $refuse('slot', ucfirst(self::cellLabel($cell, $cell['day'] !== $now->toDateString())).' can be recorded from '.$when.'.');
            }
            if ($now->gt($until)) {
                throw $refuse('given_at', ucfirst($label).' is past. If it was given, enter the time it was given.');
            }
        } elseif ($sent->lt($reach) || $sent->gt($until)) {
            $time = $sent->toDateString() === $cell['day'] ? $sent->format('g:i A') : $sent->format('j M g:i A');
            throw $refuse('given_at', "{$time} is not near {$label}: record it under the dose it was given for.");
        }

        return [$slot, $cell['day'], $cell, $at];
    }

    /**
     * Refuses a second dose given too close to another, unless it is said to be a real second dose: the cell already
     * holds a dose given, a dose of this order was given within half its interval, or the same medicine was given
     * under another order that close. A bottle is also refused while one of the same medicine is still recorded as
     * running, in words fit for a bottle. A dose sent with a time on the chart is answered on confirm_repeat; one sent
     * without, as older pages do, also on given_at, in the words those pages know.
     *
     * @param  ?array<string, mixed>  $cell
     * @param  array<string, mixed>  $settings
     * @param  Collection<int, AdmissionOrder>  $others
     */
    private static function mustNotRepeat(AdmissionOrder $o, ?string $slot, ?string $slotOn, ?array $cell, Carbon $at, Carbon $now, Admission $admission, array $settings, $others, string $prefix): void
    {
        $refuse = fn (string $key, string $words) => ValidationException::withMessages([$key === 'confirm_repeat' ? $key : $prefix.$key => $words]);
        $bottle = in_array($o->infusion, AdmissionOrder::INFUSIONS, true);
        if ($bottle) {
            try {
                $running = DoseSlots::runningAt($o, $at, $admission, $now, $settings, $others->filter(fn (AdmissionOrder $other) => in_array($other->infusion, AdmissionOrder::INFUSIONS, true)));
            } catch (Throwable $e) {
                report($e);
                $running = null;
            }
            if ($running !== null) {
                $under = $running['order'] !== null ? " under {$running['order']->title}" : '';
                $who = $running['by'] !== null ? " (started by {$running['by']})" : '';
                $words = "A bottle of {$o->title}{$under} is still recorded as running since ".self::timeOn($running['at'], $at)."{$who}: record Finished for it first, or record this one only if a second line was really started.";
                throw $refuse('confirm_repeat', $words);
            }
        }

        if ($cell !== null && $slot !== 'PRN') {
            $given = collect($cell['doses'])->where('status', 'given')->last();
            if ($given) {
                $time = Carbon::parse($given['given_at']);
                $who = $given['giver']['name'] ?? 'someone';
                if ($bottle) {
                    $ran = isset($given['ended_at']) ? ' ran '.$time->format('g:i A').' to '.self::timeOn(Carbon::parse($given['ended_at']), $time) : ' was started at '.$time->format('g:i A')." by {$who}";
                    $for = $cell['slot'] === 'STAT' ? 'the STAT' : self::clock($cell['slot']);
                    throw $refuse('confirm_repeat', "A bottle for {$for}{$ran}. Record this one as its replacement?");
                }
                throw $refuse('confirm_repeat', ucfirst(self::cellLabel($cell))." was already recorded as given at {$time->format('g:i A')} by {$who}. Record another only if a second dose really was given.");
            }
        }

        $day = $slotOn !== null && $slot !== 'PRN' ? $slotOn : $at->toDateString();
        try {
            $near = DoseSlots::closest($o, $at, $day, $admission, $now, $settings, $others);
        } catch (Throwable $e) {
            report($e);
            if ($slot !== null) {
                throw $refuse('slot', 'This dose could not be placed on the chart. Record it with the time it was given.');
            }
            // Only the old check is left: a dose given less than 30 minutes from another.
            $close = $o->doses->first(fn (AdmissionDose $d) => $d->status === 'given' && abs($d->given_at->getTimestamp() - $at->getTimestamp()) < 1800);
            if ($close) {
                $words = 'This medicine was recorded as given at '.$close->given_at->format('g:i A').', less than 30 minutes from this time. Record it again only if a second dose really was given.';
                throw ValidationException::withMessages([$prefix.'given_at' => $words, 'confirm_repeat' => $words]);
            }

            return;
        }

        $title = $o->title;
        $what = $bottle ? 'bottle' : 'dose';
        if ($near['same'] !== null) {
            $found = $near['same'];
            $for = match (true) {
                $found['slot'] === 'STAT' => " (the STAT {$what})",
                is_string($found['slot']) && DoseSlots::isTime($found['slot']) => ' (for the '.self::clock($found['slot'])." {$what}".($found['slot_on'] !== $day ? ' of '.Carbon::parse($found['slot_on'])->format('j M') : '').')',
                default => '',
            };
            $words = $bottle
                ? "A bottle of {$title} was started at ".self::timeOn($found['at'], $at).$for.', '.self::span($found['minutes']).' from this time. Record this one only if another bottle was really started; otherwise mark it Not given.'
                : "{$title} was given at ".self::timeOn($found['at'], $at).$for.', '.self::span($found['minutes']).' from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.';
        } elseif ($near['other'] !== null) {
            $found = $near['other'];
            $stat = DoseSlots::isStat($found['order']) ? ' (STAT)' : '';
            $words = "{$title} was given at ".self::timeOn($found['at'], $at)." under {$found['order']->title}{$stat}, ".self::span($found['minutes']).' from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.';
        } else {
            return;
        }

        if ($slot !== null) {
            throw $refuse('confirm_repeat', $words);
        }
        // Older pages offer to record again when they read "less than 30 minutes"; for a longer gap, they cannot.
        $close = $near['same'] ?? $near['other'];
        $older = $close['minutes'] < 30
            ? 'This medicine was recorded as given at '.$close['at']->format('g:i A').', less than 30 minutes from this time. Record it again only if a second dose really was given.'
            : $words.' If this page has no button for that, refresh it.';
        throw ValidationException::withMessages([$prefix.'given_at' => $older, 'confirm_repeat' => $words]);
    }

    /** A chart time as it is said: "10 AM", "2:30 PM", "12 noon", "12 midnight". */
    private static function clock(string $time): string
    {
        [$hours, $minutes] = array_map('intval', explode(':', $time) + [1 => 0]);
        if ($minutes === 0 && $hours === 0) {
            return '12 midnight';
        }
        if ($minutes === 0 && $hours === 12) {
            return '12 noon';
        }

        return ($hours % 12 ?: 12).($minutes ? ':'.str_pad((string) $minutes, 2, '0', STR_PAD_LEFT) : '').($hours < 12 ? ' AM' : ' PM');
    }

    /**
     * A cell as a dose is spoken of: "the 10 PM dose of 28 Nov", or "the STAT dose".
     *
     * @param  array<string, mixed>  $cell
     */
    private static function cellLabel(array $cell, bool $withDay = true): string
    {
        if ($cell['slot'] === 'STAT') {
            return 'the STAT dose';
        }

        return 'the '.self::clock($cell['slot']).' dose'.($withDay ? ' of '.Carbon::parse($cell['day'])->format('j M') : '');
    }

    /** When a dose was given, with its day when that is not the day of the dose being recorded. */
    private static function timeOn(\DateTimeInterface $given, Carbon $at): string
    {
        $given = Carbon::instance($given);

        return $given->toDateString() === $at->toDateString() ? $given->format('g:i A') : $given->format('j M g:i A');
    }

    /** "45 minutes", "1 hour 10 minutes", "6 hours". */
    private static function span(int $minutes): string
    {
        if ($minutes < 1) {
            return 'less than a minute';
        }
        $hours = intdiv($minutes, 60);
        $rest = $minutes % 60;
        $words = array_filter([
            $hours ? $hours.($hours === 1 ? ' hour' : ' hours') : null,
            $rest ? $rest.($rest === 1 ? ' minute' : ' minutes') : null,
        ]);

        return implode(' ', $words);
    }
}
