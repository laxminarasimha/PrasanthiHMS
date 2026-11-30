<?php

namespace App\Support;

use App\Http\Controllers\Api\IpdChartController;
use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionNote;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * The nursing handover, written once for the notes' screen, the phone app and their endpoints: a nursing note given as
 * the outgoing nurse's handover and taken by the incoming nurse (the owner, 30 Nov 2026), and every note of a stay as
 * the screens read it.
 *
 * A handover is a mark on a nursing note, never a kind of its own. Given in a handover's window (7 to 10 AM and PM by
 * default) it is that shift's handover, the 8 AM or 8 PM one; given at any other time while the patient is admitted it
 * is a handover of its own, "Handover at 3:10 PM", to be taken until the next handover's reminders begin; and given in
 * a window soon after the patient changed bed, the nurse says whether it is for the shift or for the move (answer 15).
 * Only the ward's nurses (those who chart and do not approve IPD work) give and take handovers; the note's own author
 * never takes it. Taken is the incoming nurse's signature under the text her screen showed: the fingerprint she saw is
 * sent back and kept, so a change made after it reads "changed after it was taken". A Taken pressed by mistake is taken
 * back by the nurse who pressed it, until the next handover's reminders begin.
 *
 * Every mark is written by one guarded update of the base query (never Eloquent's save), so two presses at once give
 * one answer and the note's updated_at keeps meaning "text last saved". Nothing here holds the case or locks a row:
 * the guarded updates are what decide. Who may write, change or delete a note is as it always was; the marks follow
 * the note. Every time is the server's, compared in PHP.
 */
final class Handover
{
    /** Outside every handover's window, the nurse's own notes of the last hour are offered to be given as a handover. */
    public const GIVE_RECENT_MINUTES = 60;

    // ---- What a handover given now is for ----

    /**
     * What a handover marked now is filed as: the 8 AM or 8 PM handover whose window holds now, or closed less than
     * MARK_GRACE_MINUTES ago (['kind' => 'shift', 'for' => that time]); a handover of its own outside every window
     * (['kind' => 'other', 'for' => this minute]); or, in a window, the bed move the nurse said it is for (['kind' =>
     * 'move', 'for' => this minute]). In a window when the patient's bed changed since it opened and she has not said
     * which, nothing is filed: she is asked, both answers worded, neither chosen for her.
     *
     * @param  array<string, mixed>  $settings
     * @return array{kind: string, for: CarbonImmutable}
     *
     * @throws ValidationException
     */
    public static function filing(Admission $admission, CarbonImmutable $now, array $settings, ?string $asked): array
    {
        $shift = NursingTimes::handoverFor($now, $settings, NursingTimes::MARK_GRACE_MINUTES);
        if ($shift === null) {
            return ['kind' => 'other', 'for' => $now->startOfMinute()];
        }
        if ($asked === 'move') {
            return ['kind' => 'move', 'for' => $now->startOfMinute()];
        }
        if ($asked !== 'shift') {
            $move = self::moveBetween($admission, $shift->subMinutes(self::opens($settings)), $now);
            if ($move !== null) {
                self::askWhich($shift, $move);
            }
        }

        return ['kind' => 'shift', 'for' => $shift];
    }

    /**
     * The patient's latest change of bed between two moments: when, and the bed moved to ("ICU · Bed 2"). Read through
     * AdmissionBed::joined(), so the doubled rows written until 29 Nov 2026 are no move, nor a reopening into the same
     * bed; a bed is told apart by its id, or by its ward, room and number when it has none.
     *
     * @return array{at: CarbonImmutable, to: string}|null
     */
    public static function moveBetween(Admission $admission, CarbonInterface $from, CarbonInterface $to): ?array
    {
        $found = null;
        foreach (self::moves($admission) as $move) {
            if ($move['at']->gte($from) && $move['at']->lte($to)) {
                $found = $move;
            }
        }

        return $found;
    }

    /**
     * Every change of the patient's bed, in order: when, and the bed moved to. Read as moveBetween() reads them.
     *
     * @return list<array{at: CarbonImmutable, to: string}>
     */
    private static function moves(Admission $admission): array
    {
        $rows = AdmissionBed::query()->where('admission_id', $admission->id)->orderBy('from_at')->orderBy('id')->get();
        $last = null;
        $moves = [];
        foreach (AdmissionBed::joined($rows) as $row) {
            $bed = $row->bed_id ? 'bed '.$row->bed_id : 'at '.mb_strtolower(trim($row->ward.'|'.$row->room.'|'.$row->bed_no));
            if ($last !== null && $last !== $bed && $row->from_at !== null) {
                $moves[] = ['at' => CarbonImmutable::instance($row->from_at), 'to' => Bed::label($row->ward, $row->room, $row->bed_no)];
            }
            $last = $bed;
        }

        return $moves;
    }

    /**
     * The bed a handover for a bed move was for: the latest move up to the minute it was marked (a move handover is
     * marked only after a move in its window, so that is the one the nurse chose). Null when no move is found then.
     *
     * @param  list<array{at: CarbonImmutable, to: string}>  $moves
     */
    private static function movedTo(array $moves, CarbonInterface $marked): ?string
    {
        $to = null;
        $until = CarbonImmutable::instance($marked)->startOfMinute()->addMinute();
        foreach ($moves as $move) {
            if ($move['at']->lt($until)) {
                $to = $move['to'];
            }
        }

        return $to;
    }

    /**
     * What the notes' screen needs besides the notes, for a login that gives handovers on a stay still admitted: the
     * shift handover a mark made now is filed for, and until when (its window's end and the grace); otherwise when the
     * next window opens and for which handover; a bed change since the window opened (the nurse is then asked which);
     * and the windows in words. Null for anyone else. The screen moves it on by the clock between reads.
     *
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>|null
     */
    public static function preview(Admission $admission, User $viewer, CarbonImmutable $now, array $settings): ?array
    {
        if (! $viewer->onWard() || $admission->status !== 'admitted') {
            return null;
        }
        $opens = self::opens($settings);
        $write = (int) ($settings['handover_write_minutes'] ?? NursingTimes::DEFAULTS['handover_write_minutes']);
        $shift = NursingTimes::handoverFor($now, $settings, NursingTimes::MARK_GRACE_MINUTES);
        if ($shift !== null) {
            $move = self::moveBetween($admission, $shift->subMinutes($opens), $now);

            return [
                'shift' => ['for' => self::stamp($shift), 'until' => self::stamp($shift->addMinutes($write + NursingTimes::MARK_GRACE_MINUTES))],
                'next' => null,
                'move' => $move === null ? null : ['at' => self::stamp($move['at']), 'to' => $move['to']],
                'windows' => NursingTimes::windowsInWords($settings),
            ];
        }
        $next = NursingTimes::takeUntil($now, $settings);

        return [
            'shift' => null,
            'next' => ['opens_at' => self::stamp($next), 'for' => self::stamp($next->addMinutes($opens))],
            'move' => null,
            'windows' => NursingTimes::windowsInWords($settings),
        ];
    }

    // ---- Given, taken back, taken, and a Taken taken back ----

    /**
     * An existing nursing note given as its author's handover (POST …/notes/{note}/handover): only by its author, who
     * must work on the ward, while the patient is admitted. A note already given answers as it is when the same press
     * comes again (a lost reply sent once more); given for another handover, it is refused.
     *
     * @param  array<string, mixed>  $settings
     */
    public static function give(Admission $admission, AdmissionNote $note, User $by, ?string $asked, CarbonImmutable $now, array $settings): void
    {
        self::mustWorkOnWard($by);
        if ($note->kind !== 'nursing') {
            throw ValidationException::withMessages(['note' => 'Only a nursing note is given as a handover.']);
        }
        if ((int) $note->created_by !== (int) $by->id) {
            throw ValidationException::withMessages(['note' => 'Only the nurse who wrote this note can give it as her handover.']);
        }
        self::mustBeIn($admission, 'note', 'This patient is no longer admitted: a handover is given only while the patient is in.');
        if ($note->handover_for !== null) {
            self::alreadyGiven($note, $now, $settings);
            self::nothingChanged();

            return;
        }
        $filing = self::filing($admission, $now, $settings, $asked);
        $marked = AdmissionNote::query()->whereKey($note->id)->whereNull('handover_for')->where('created_by', $by->id)->toBase()
            ->update(['handover_for' => $filing['for'], 'handover_kind' => $filing['kind'], 'handover_at' => $now]);
        if ($marked === 0) {
            // Given meanwhile from another screen of hers: it stands as it was given there.
            $fresh = AdmissionNote::query()->find($note->id);
            if ($fresh === null || $fresh->handover_for === null) {
                throw ValidationException::withMessages(['note' => 'This note could not be given: read the notes again.']);
            }
            self::nothingChanged();
        }
    }

    /**
     * The giver takes her handover back (DELETE …/notes/{note}/handover), until someone takes it: the note stays, no
     * longer a handover, and the patient is back on "to write". A second press finds it already taken back.
     */
    public static function takeBack(AdmissionNote $note, User $by): void
    {
        if ((int) $note->created_by !== (int) $by->id) {
            throw ValidationException::withMessages(['note' => 'Only the nurse who gave this handover can take it back.']);
        }
        if ($note->handover_for === null) {
            self::nothingChanged();

            return;
        }
        if ($note->taken_at !== null) {
            throw ValidationException::withMessages(['note' => self::takenWords($note).': it can no longer be taken back.']);
        }
        $done = AdmissionNote::query()->whereKey($note->id)->whereNull('taken_at')->whereNotNull('handover_for')->where('created_by', $by->id)->toBase()
            ->update(['handover_for' => null, 'handover_kind' => null, 'handover_at' => null]);
        if ($done === 0) {
            $fresh = AdmissionNote::query()->with('taker:id,name')->find($note->id);
            if ($fresh !== null && $fresh->taken_at !== null) {
                throw ValidationException::withMessages(['note' => self::takenWords($fresh).': it can no longer be taken back.']);
            }
            // Taken back meanwhile from another screen of hers (or the note deleted): nothing was left to do here.
            self::nothingChanged();
        }
    }

    /**
     * The incoming nurse takes the handover (POST …/notes/{note}/taken {mark}), as her screen showed it: a nurse on the
     * ward, never its author, while the patient is admitted, from half an hour before the handover (or from its
     * giving) until the next handover's reminders begin. The fingerprint she saw must still be the note's: a note
     * changed after her screen showed it is refused, to be read again. The first press wins; her own Taken pressed
     * again answers as it is; after a change she, and only she, takes it again to say she read it again.
     *
     * @param  array<string, mixed>  $settings
     */
    public static function take(Admission $admission, AdmissionNote $note, User $by, string $mark, CarbonImmutable $now, array $settings): void
    {
        self::mustWorkOnWard($by);
        if ($note->kind !== 'nursing' || $note->handover_for === null) {
            throw ValidationException::withMessages(['note' => 'This note is not a handover now: read the notes again.']);
        }
        self::mustBeIn($admission, 'note', 'This patient is no longer admitted: a handover is taken only while the patient is in.');
        if ($note->created_by !== null && (int) $note->created_by === (int) $by->id) {
            throw ValidationException::withMessages(['note' => 'You gave this handover: the next nurse takes it.']);
        }
        $for = CarbonImmutable::instance($note->handover_for);
        $from = $for->subMinutes(NursingTimes::TAKE_EARLY_MINUTES);
        if ($note->handover_at !== null && CarbonImmutable::instance($note->handover_at)->gt($from)) {
            $from = CarbonImmutable::instance($note->handover_at);
        }
        if ($now->lt($from)) {
            throw ValidationException::withMessages(['note' => 'Taken opens at '.self::said($from).', half an hour before the handover.']);
        }
        $until = NursingTimes::takeUntil($for, $settings);
        if (! $now->lt($until)) {
            throw ValidationException::withMessages(['note' => 'This handover could be taken until '.self::said($until).', when the next handover’s reminders began.']);
        }
        $current = $note->fingerprint();
        $mine = $note->taken_at !== null && (int) $note->taken_by === (int) $by->id;
        if ($note->taken_at !== null && ! $mine) {
            throw ValidationException::withMessages(['note' => 'Already '.lcfirst(self::takenWords($note)).'.']);
        }
        if ($mine && $note->taken_mark === $current) {
            self::nothingChanged();

            return;
        }
        if (! hash_equals($current, $mark)) {
            throw ValidationException::withMessages(['mark' => 'This note was changed'.self::changedBy($note).' after your screen showed it: read it again.']);
        }

        $done = $note->taken_at === null
            ? AdmissionNote::query()->whereKey($note->id)->whereNull('taken_at')->whereNotNull('handover_at')->whereNotNull('handover_for')
                ->where(fn (Builder $q) => $q->whereNull('created_by')->orWhere('created_by', '!=', $by->id))->toBase()
                ->update(['taken_by' => $by->id, 'taken_at' => $now, 'taken_mark' => $mark])
            : self::stillAsStored(AdmissionNote::query()->whereKey($note->id)->where('taken_by', $by->id), $note->taken_mark)->toBase()
                ->update(['taken_at' => $now, 'taken_mark' => $mark]);
        if ($done === 0) {
            // Read again outside any step, so the nurse who pressed first is named as the database now has it.
            $fresh = AdmissionNote::query()->with('taker:id,name')->find($note->id);
            if ($fresh === null || $fresh->handover_for === null) {
                throw ValidationException::withMessages(['note' => 'The nurse who gave it took this handover back: it is no longer a handover.']);
            }
            if ($fresh->taken_at !== null && (int) $fresh->taken_by !== (int) $by->id) {
                throw ValidationException::withMessages(['note' => 'Already '.lcfirst(self::takenWords($fresh)).'.']);
            }
            throw ValidationException::withMessages(['mark' => 'This note changed meanwhile: read it again.']);
        }
    }

    /**
     * A Taken pressed by mistake, taken back by the nurse who pressed it (DELETE …/notes/{note}/taken), until the next
     * handover's reminders begin: the handover is to be taken again by the others. Written in the audit record.
     *
     * @param  array<string, mixed>  $settings
     */
    public static function untake(Admission $admission, AdmissionNote $note, User $by, CarbonImmutable $now, array $settings): void
    {
        if ($note->handover_for === null) {
            throw ValidationException::withMessages(['note' => 'This note is not a handover now: read the notes again.']);
        }
        if ($note->taken_at === null) {
            // Taken back already (the same press sent again): nothing is left to do.
            self::nothingChanged();

            return;
        }
        if ((int) $note->taken_by !== (int) $by->id) {
            throw ValidationException::withMessages(['note' => 'Only the nurse who pressed Taken can take it back.']);
        }
        $until = NursingTimes::takeUntil(CarbonImmutable::instance($note->handover_for), $settings);
        if (! $now->lt($until)) {
            throw ValidationException::withMessages(['note' => 'Too late to take back: the next handover’s reminders began at '.self::said($until).'.']);
        }
        $takenAt = CarbonImmutable::instance($note->taken_at);
        $done = self::stillAsStored(AdmissionNote::query()->whereKey($note->id)->where('taken_by', $by->id), $note->taken_mark)->toBase()
            ->update(['taken_by' => null, 'taken_at' => null, 'taken_mark' => null]);
        if ($done === 0) {
            $fresh = AdmissionNote::query()->find($note->id);
            if ($fresh !== null && $fresh->taken_at === null) {
                self::nothingChanged();

                return;
            }
            throw ValidationException::withMessages(['note' => 'Your Taken changed meanwhile: read the notes again.']);
        }
        AuditLog::record('ipd.handover_untaken', $admission->patient_id, $admission,
            "IPD {$admission->ipd_no}: ".self::noteWords($note).' · '.self::forWords($note).' · it had been taken at '.self::said($takenAt).'; taken back as pressed by mistake');
    }

    // ---- Every note of a stay, as the screens read them ----

    /**
     * Every note of the stay as the screens read it, newest first, a bare list as every older screen and the phone app
     * read it: each note as it is kept (its author's name with it), and beside it who last changed its text and when
     * (changed_at, the server's time: a mark never moves it), its fingerprint (mark, sent back with Taken), who took
     * its handover and whether it was changed after, the round it charted read from the chart (its figures only for
     * those who may read the chart), and what this login may do with its handover now (handover_actions). Every read
     * of a column or table the nursing chart added is guarded: a database one release behind answers the notes as
     * before.
     *
     * @param  array<string, mixed>|null  $settings
     * @return list<array<string, mixed>>
     */
    public static function present(Admission $admission, User $viewer, ?CarbonImmutable $now = null, ?array $settings = null): array
    {
        $now ??= CarbonImmutable::instance(now());
        $settings ??= NursingTimes::settings();
        $notes = $admission->notes()->with(['author:id,name', 'editor:id,name', 'taker:id,name'])->get();
        $open = $admission->status === 'admitted';
        $onWard = $viewer->onWard();
        $readable = IpdChartController::mayRead($viewer);

        $ids = $notes->pluck('admission_vital_id')->filter()->map(fn ($id) => (int) $id)->unique()->values()->all();
        $vitals = $ids === [] ? collect() : DoseSlots::safely(fn () => AdmissionVital::query()->whereIn('id', $ids)->get()->keyBy('id'), collect());
        $gaveFor = $onWard ? DoseSlots::safely(fn () => self::shiftsGivenBy($viewer, $notes), []) : [];
        $current = NursingTimes::current($now, $settings);
        $giveFrom = $current !== null ? $current['opens_at'] : $now->subMinutes(self::GIVE_RECENT_MINUTES);
        // The beds moved to, read once and only when a note is a handover for a bed move (owner, answer 15: "for the
        // move to ICU bed 2"); a failed read names no bed.
        $moves = $notes->contains(fn (AdmissionNote $n) => $n->handover_kind === 'move' && $n->handover_for !== null)
            ? DoseSlots::safely(fn () => self::moves($admission), [])
            : [];

        return $notes->map(function (AdmissionNote $note) use ($viewer, $open, $now, $settings, $readable, $vitals, $gaveFor, $giveFrom, $moves) {
            $mark = $note->fingerprint();
            $row = $note->toArray();
            $row['mark'] = $mark;
            $row['changed_at'] = $note->updated_at?->format('Y-m-d H:i');
            $row['changed_after_taken'] = $note->taken_at !== null && $note->taken_mark !== $mark;
            $row['handover_actions'] = self::actions($note, $viewer, $open, $now, $settings, $giveFrom, $gaveFor);
            $row['figures'] = self::figures($note, $vitals, $readable);
            if ($note->handover_kind === 'move' && $note->handover_for !== null) {
                $row['handover_move_to'] = self::movedTo($moves, $note->handover_for);
            }

            return $row;
        })->values()->all();
    }

    /**
     * What this login may do with a note's handover now, as the server allows it: give (her own nursing note, written
     * in the window open now or in the last hour, not yet given, while the patient is admitted), take back (her own
     * handover, not yet taken), take (NursingTimes::toTake(), while admitted; never for a nurse who gave a handover for
     * the same shift time herself, as she is the one going off duty: this only hides it) and untake (her own Taken,
     * until the next handover's reminders begin).
     *
     * @param  array<string, mixed>  $settings
     * @param  list<string>  $gaveFor
     * @return list<string>
     */
    private static function actions(AdmissionNote $note, User $viewer, bool $open, CarbonImmutable $now, array $settings, CarbonImmutable $giveFrom, array $gaveFor): array
    {
        $mine = $note->created_by !== null && (int) $note->created_by === (int) $viewer->id;
        if ($note->handover_for === null) {
            $recent = $note->created_at !== null && CarbonImmutable::instance($note->created_at)->gte($giveFrom);

            return $note->kind === 'nursing' && $mine && $open && $viewer->onWard() && $recent ? ['give'] : [];
        }
        $actions = [];
        if ($mine && $note->taken_at === null) {
            $actions[] = 'take_back';
        }
        $wentOff = self::isShift($note) && in_array($note->handover_for->format('Y-m-d H:i'), $gaveFor, true);
        if ($open && ! $wentOff && NursingTimes::toTake($note, $viewer, $now, $settings)) {
            $actions[] = 'take';
        }
        if ($note->taken_at !== null && (int) $note->taken_by === (int) $viewer->id && $now->lt(NursingTimes::takeUntil(CarbonImmutable::instance($note->handover_for), $settings))) {
            $actions[] = 'untake';
        }

        return $actions;
    }

    /**
     * The shift handover times, among this stay's notes given by others, for which this nurse gave a handover of her
     * own on any bed: with no duty list, she is the one going off duty at that time. One query.
     *
     * @param  Collection<int, AdmissionNote>  $notes
     * @return list<string>
     */
    private static function shiftsGivenBy(User $viewer, Collection $notes): array
    {
        $times = $notes->filter(fn (AdmissionNote $n) => $n->handover_for !== null && self::isShift($n) && (int) $n->created_by !== (int) $viewer->id)
            ->map(fn (AdmissionNote $n) => $n->handover_for->format('Y-m-d H:i:s'))->unique()->values()->all();
        if ($times === []) {
            return [];
        }

        return AdmissionNote::query()->where('created_by', $viewer->id)->whereIn('handover_for', $times)
            ->where(fn (Builder $q) => $q->whereNull('handover_kind')->orWhere('handover_kind', 'shift'))
            ->get(['handover_for'])->map(fn (AdmissionNote $n) => $n->handover_for->format('Y-m-d H:i'))->unique()->values()->all();
    }

    /**
     * The round a note charted, read from the chart: its time and readings for those who may read the chart, only
     * that it was charted for anyone else. None when the round is gone (removed by its maker).
     *
     * @param  Collection<int, AdmissionVital>  $vitals
     * @return array<string, mixed>|null
     */
    private static function figures(AdmissionNote $note, Collection $vitals, bool $readable): ?array
    {
        $vital = $note->admission_vital_id ? $vitals->get((int) $note->admission_vital_id) : null;
        if (! $vital instanceof AdmissionVital) {
            return null;
        }
        $shown = ['vital_id' => (int) $vital->id, 'at' => $vital->recorded_at?->format('Y-m-d H:i'), 'readable' => $readable];
        if (! $readable) {
            return $shown;
        }
        $whole = fn ($value) => $value === null ? null : (int) $value;

        return $shown + [
            'bp' => $vital->bp_systolic !== null && $vital->bp_diastolic !== null ? "{$vital->bp_systolic}/{$vital->bp_diastolic}" : null,
            'pulse' => $whole($vital->pulse), 'resp_rate' => $whole($vital->resp_rate),
            'temperature_f' => $vital->temperature_f === null ? null : (float) $vital->temperature_f, 'spo2' => $whole($vital->spo2),
            'pain' => $whole($vital->pain_score), 'pain_scale' => in_array($vital->pain_scale, AdmissionVital::PAIN_SCALES, true) ? $vital->pain_scale : null,
        ];
    }

    // ---- The record's words: what a note carried, never its text ----

    /**
     * The audit line of a new note that gives a handover, records a fall or charts a round: "nursing note 30 Nov 7:45 PM
     * · given as the 8 PM handover · patient fell at 30 Nov 2:40 AM · observations charted: BP, P, T". Never the text.
     */
    public static function addedWords(Admission $admission, AdmissionNote $note, ?AdmissionVital $vital): string
    {
        $parts = [self::noteWords($note, false)];
        if ($note->handover_for !== null) {
            $parts[] = 'given as '.self::forWords($note);
        }
        if ($note->fell_at !== null) {
            $parts[] = 'patient fell at '.self::said($note->fell_at, true);
        }
        if ($vital !== null) {
            $parts[] = 'observations charted: '.self::readingNames($vital);
        }

        return "IPD {$admission->ipd_no}: ".implode(' · ', $parts);
    }

    /**
     * The audit line of a deleted note: its kind, time and author, the handover it was (given, taken), the fall it
     * recorded and the round it charted (which stays on the chart). Never its text.
     */
    public static function deletedWords(Admission $admission, AdmissionNote $note): string
    {
        $parts = [self::noteWords($note)];
        if ($note->handover_for !== null) {
            $parts[] = 'given as '.self::forWords($note).($note->handover_at !== null ? ' at '.self::said($note->handover_at, true) : '');
            $parts[] = $note->taken_at !== null ? lcfirst(self::takenWords($note)) : 'not taken';
        }
        if ($note->fell_at !== null) {
            $parts[] = 'it recorded a fall at '.self::said($note->fell_at, true);
        }
        if ($note->admission_vital_id !== null) {
            $vital = DoseSlots::safely(fn () => AdmissionVital::query()->find($note->admission_vital_id), null);
            $parts[] = $vital instanceof AdmissionVital
                ? 'its observations of '.self::said($vital->recorded_at, true).' stay on the chart'
                : 'the observations it charted had been removed';
        }

        return "IPD {$admission->ipd_no}: ".implode(' · ', $parts);
    }

    /** The audit line of a fall set, moved or cleared on a note's change: before and after, never the text. */
    public static function fallChangedWords(Admission $admission, AdmissionNote $note, ?CarbonInterface $before, ?CarbonInterface $after): string
    {
        $was = $before === null ? 'none' : self::said($before, true);
        $now = $after === null ? 'removed' : self::said($after, true);

        return "IPD {$admission->ipd_no}: ".self::noteWords($note).' · the fall it records: '.$was.' → '.$now;
    }

    /** "nursing note 30 Nov 7:45 PM by Sample Nurse A". */
    private static function noteWords(AdmissionNote $note, bool $author = true): string
    {
        $name = $author ? ($note->relationLoaded('author') ? $note->author?->name : $note->author()->value('name')) : null;
        $kind = ['clinical' => 'clinical note', 'nursing' => 'nursing note', 'ot' => 'OT note'][$note->kind] ?? 'note';

        return trim($kind.' '.($note->noted_at !== null ? self::said($note->noted_at, true) : '').($name ? ' by '.$name : ''));
    }

    /** "the 8 PM handover", "a handover at 3:10 PM", "a handover for a bed move at 7:40 PM". */
    private static function forWords(AdmissionNote $note): string
    {
        $for = $note->handover_for;
        if ($for === null) {
            return 'no handover';
        }

        return match ($note->handover_kind) {
            'other' => 'a handover at '.self::said($for),
            'move' => 'a handover for a bed move at '.self::said($for),
            default => 'the '.self::said($for).' handover',
        };
    }

    /** "Taken by Sample Nurse B at 8:05 PM". */
    private static function takenWords(AdmissionNote $note): string
    {
        $name = $note->relationLoaded('taker') ? $note->taker?->name : ($note->taken_by ? User::query()->whereKey($note->taken_by)->value('name') : null);

        return 'Taken by '.($name ?? 'someone').($note->taken_at !== null ? ' at '.self::said($note->taken_at) : '');
    }

    /** " at 8:04 PM by Sample Nurse A": when the text was last saved, and by whom. */
    private static function changedBy(AdmissionNote $note): string
    {
        $who = $note->updated_by ? ($note->relationLoaded('editor') ? $note->editor?->name : User::query()->whereKey($note->updated_by)->value('name')) : null;

        return ($note->updated_at !== null ? ' at '.self::said($note->updated_at) : '').($who ? ' by '.$who : '');
    }

    /** "BP, P, RR, T, SpO₂, pain": the readings a round carried. */
    private static function readingNames(AdmissionVital $vital): string
    {
        $names = array_filter([
            $vital->bp_systolic !== null ? 'BP' : null, $vital->pulse !== null ? 'P' : null, $vital->resp_rate !== null ? 'RR' : null,
            $vital->temperature_f !== null ? 'T' : null, $vital->spo2 !== null ? 'SpO₂' : null, $vital->pain_score !== null ? 'pain' : null,
        ]);

        return $names === [] ? 'none' : implode(', ', $names);
    }

    // ---- Helpers ----

    /** A shift handover (the 8 AM or 8 PM one): marked as such, or marked before handovers had kinds. */
    private static function isShift(AdmissionNote $note): bool
    {
        return $note->handover_kind === null || $note->handover_kind === 'shift';
    }

    /** Handovers are given and taken by the ward's nurses: those who chart and do not approve IPD work. */
    private static function mustWorkOnWard(User $user): void
    {
        abort_unless($user->onWard(), 403, 'Handovers are given and taken by the ward’s nurses.');
    }

    private static function mustBeIn(Admission $admission, string $key, string $words): void
    {
        if ($admission->status !== 'admitted') {
            throw ValidationException::withMessages([$key => $words]);
        }
    }

    /**
     * A press that changed nothing (the same press sent again, or its work done meanwhile from another screen) leaves
     * no line in the record, as a second round removal leaves none: the record's catch-all is told it has nothing to
     * add.
     */
    private static function nothingChanged(): void
    {
        AuditLog::$written = true;
    }

    /**
     * A note already given, given again: as it is, when it is the same handover (a lost reply sent once more), else
     * refused with what it was given as.
     *
     * @param  array<string, mixed>  $settings
     */
    private static function alreadyGiven(AdmissionNote $note, CarbonImmutable $now, array $settings): void
    {
        $shift = NursingTimes::handoverFor($now, $settings, NursingTimes::MARK_GRACE_MINUTES);
        $given = $note->handover_at !== null ? CarbonImmutable::instance($note->handover_at) : null;
        $same = self::isShift($note)
            ? $shift !== null && $shift->equalTo($note->handover_for)
            : $given !== null && $given->gte($now->subMinutes(NursingTimes::MARK_GRACE_MINUTES * 2));
        if (! $same) {
            throw ValidationException::withMessages(['note' => 'This note is already given as '.self::forWords($note).'. Write a new note for this handover.']);
        }
    }

    /**
     * The handover a nurse is asked to choose: the shift's, or the bed move's. Neither is chosen for her; the answer
     * carries both, worded, for the screen's two buttons.
     *
     * @param  array{at: CarbonImmutable, to: string}  $move
     *
     * @throws ValidationException
     */
    private static function askWhich(CarbonImmutable $shift, array $move): never
    {
        $words = 'The patient moved to '.$move['to'].' at '.self::said($move['at']).'. Is this note for the '.self::said($shift).' handover, or for the move?';
        $refusal = ValidationException::withMessages(['handover_kind' => $words]);
        $refusal->response = response()->json([
            'message' => $words,
            'errors' => ['handover_kind' => [$words]],
            'choices' => ['shift' => 'For the '.self::said($shift).' handover', 'move' => 'For the move to '.$move['to']],
        ], 422);

        throw $refusal;
    }

    /**
     * The guarded update's "still as it was read": the Taken mark stored then (or none).
     *
     * @param  Builder<AdmissionNote>  $query
     * @return Builder<AdmissionNote>
     */
    private static function stillAsStored(Builder $query, ?string $stored): Builder
    {
        return $stored === null ? $query->whereNull('taken_mark') : $query->where('taken_mark', $stored);
    }

    /** @param  array<string, mixed>  $settings */
    private static function opens(array $settings): int
    {
        return (int) ($settings['handover_opens_minutes'] ?? NursingTimes::DEFAULTS['handover_opens_minutes']);
    }

    private static function stamp(CarbonInterface $at): string
    {
        return $at->format('Y-m-d H:i');
    }

    /** "8 PM", "7:35 PM", or with its day ("30 Nov 2:40 AM"). */
    private static function said(CarbonInterface $at, bool $withDay = false): string
    {
        $hours = (int) $at->format('G');
        $minutes = (int) $at->format('i');
        $time = ($hours % 12 ?: 12).($minutes ? ':'.str_pad((string) $minutes, 2, '0', STR_PAD_LEFT) : '').($hours < 12 ? ' AM' : ' PM');

        return $withDay ? $at->format('j M').' '.$time : $time;
    }
}
