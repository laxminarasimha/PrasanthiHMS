<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionNote;
use App\Models\AdmissionScore;
use App\Models\AdmissionVital;
use App\Models\Bed;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use DateTimeInterface;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;

/**
 * The ward's nursing checks, read once for the Ward view and for To do alike, so the two never disagree: for each
 * admitted patient, when the vitals fall due (a round with temperature, pulse and breathing rate restarts the hours;
 * a BP or SpO₂ check alone does not), whether the fall-risk score (Morse) is due and why, the handover whose line is
 * open now, and the handover notes still to be taken.
 *
 * Read in a handful of queries whatever the number of beds, each fact in its own guard: a fact that cannot be read is
 * marked failed for every bed ("check by hand"), never left out as if nothing were due, and the other facts still
 * stand. Each stay is then worked out in a guard of its own. Every time is the server's, compared here in PHP, never
 * by the database's clock; times out are the server's local "Y-m-d H:i". Nothing here is written, and nothing is
 * worked out from what a nurse might do: only from what was recorded.
 */
final class WardNursing
{
    /** Said, on the Ward card and in To do, for a patient whose nursing checks could not be worked out. */
    public const NOT_WORKED_OUT = 'The nursing checks could not be worked out: open the chart and check by hand.';

    /** A round's readings as the lines name them, in the booklet's order: BP, pulse, RR, temperature, SpO₂. */
    public const READING_WORDS = ['bp' => 'BP', 'pulse' => 'pulse', 'resp_rate' => 'RR', 'temperature_f' => 'temperature', 'spo2' => 'SpO₂'];

    /** How far back handover notes still to be taken are looked for: none is to be taken longer than this. */
    private const TAKE_LOOK_HOURS = 36;

    /** Of two reasons for a fall-risk score that fall due together, the one named first. A fall always comes first. */
    private const OCCASION_ORDER = ['fall', 'operation', 'moved', 'reopened', 'admission', 'daily'];

    /**
     * Each admitted stay's nursing facts, by admission id: vitals, fall_risk, handover, to_take and failed (per fact),
     * as nursingTypes.ts' WardNursing has them.
     *
     * @param  Collection<int, Admission>  $admitted
     * @param  array<string, mixed>  $settings  NursingTimes::settings(), read once for the request
     * @return array<int, array<string, mixed>>
     */
    public static function ward(Collection $admitted, CarbonInterface $now, array $settings): array
    {
        return self::read($admitted, $now, $settings)['beds'];
    }

    /**
     * The same facts, with the handover notes still to be taken as they were read (To do asks NursingTimes::toTake() of
     * each, the rule the Taken button follows), and who gave or took each shift handover, by its time, on any stay (one
     * gone home since included).
     *
     * @param  Collection<int, Admission>  $admitted
     * @param  array<string, mixed>  $settings
     * @return array{beds: array<int, array<string, mixed>>, notes: Collection<int, AdmissionNote>, gave: array<string, list<int>>, took: array<string, list<int>>}
     */
    public static function read(Collection $admitted, CarbonInterface $now, array $settings): array
    {
        $now = CarbonImmutable::instance($now);
        $stays = $admitted->filter(fn ($a) => $a instanceof Admission && $a->status === 'admitted')->keyBy('id');
        if ($stays->isEmpty()) {
            return ['beds' => [], 'notes' => collect(), 'gave' => [], 'took' => []];
        }
        $ids = $stays->keys()->map(fn ($id) => (int) $id)->values()->all();

        $vitals = DoseSlots::safely(fn () => self::vitalRows($ids), null);
        $fall = self::fallInputs($ids);
        $notes = DoseSlots::safely(fn () => self::handoverNotes($ids, $now), null);
        $names = self::names($vitals, $fall, $notes);
        $current = NursingTimes::current($now, $settings);
        $byStay = $notes === null ? collect() : $notes->groupBy(fn (AdmissionNote $n) => (int) $n->admission_id);

        $beds = [];
        foreach ($stays as $id => $a) {
            $v = $vitals === null ? null : DoseSlots::safely(fn () => self::vitalsOf($a, $vitals[$id] ?? [], $now, $settings, $names), null);
            $f = $fall === null ? null : DoseSlots::safely(fn () => self::fallRiskOf($a, $fall, $now, $settings, $names), null);
            $h = $notes === null ? null : DoseSlots::safely(fn () => self::handoverOf($a, $byStay->get($id, collect()), $current, $now, $settings, $names), null);
            $beds[$id] = [
                'vitals' => $v ?? self::vitalsUnknown($now),
                'fall_risk' => $f === null ? self::fallRiskUnknown() : self::shown($f),
                'handover' => $h['handover'] ?? null,
                'to_take' => $h['to_take'] ?? [],
                'failed' => ['vitals' => $v === null, 'fall_risk' => $f === null, 'handover' => $h === null],
            ];
        }

        // Who gave and who took each shift handover, over every stay that may hold one still to be taken, those gone home
        // since included: a nurse whose only note for 8 PM was on a patient who has left is still the one going off (or
        // coming on), as the Taken button reckons it. Should that read fail, the admitted stays' own notes stand in.
        [$gave, $took] = DoseSlots::safely(fn () => self::shiftHands(self::shiftNotes($now)), null)
            ?? ($notes === null ? [[], []] : self::shiftHands($notes));

        return ['beds' => $beds, 'notes' => $notes === null ? collect() : $notes->keyBy('id'), 'gave' => $gave, 'took' => $took];
    }

    /**
     * A bed's facts when nothing could be worked out at all: every one failed, so each screen says "check by hand".
     *
     * @return array<string, mixed>
     */
    public static function unknown(CarbonInterface $now): array
    {
        return [
            'vitals' => self::vitalsUnknown(CarbonImmutable::instance($now)), 'fall_risk' => self::fallRiskUnknown(), 'handover' => null, 'to_take' => [],
            'failed' => ['vitals' => true, 'fall_risk' => true, 'handover' => true],
        ];
    }

    /**
     * The fall risk of each of these stays as it is at $now, with what a score saved at $now would be filed for
     * (`asked`: its occasion and why, or null when nothing made one due): the Morse part's "Due: …" line and a new
     * score's occasion. One rule with the Ward view and To do. Null for a stay whose facts could not be read.
     *
     * @param  Collection<int, Admission>  $stays
     * @param  array<string, mixed>  $settings
     * @return array<int, array<string, mixed>|null>
     */
    public static function fallRisk(Collection $stays, CarbonInterface $now, array $settings): array
    {
        $now = CarbonImmutable::instance($now);
        $stays = $stays->filter(fn ($a) => $a instanceof Admission)->keyBy('id');
        if ($stays->isEmpty()) {
            return [];
        }
        $fall = self::fallInputs($stays->keys()->map(fn ($id) => (int) $id)->all());
        $names = self::names(null, $fall, null);
        $out = [];
        foreach ($stays as $id => $a) {
            $out[$id] = $fall === null ? null : DoseSlots::safely(fn () => self::fallRiskOf($a, $fall, $now, $settings, $names), null);
        }

        return $out;
    }

    /**
     * The latest Morse score of each stay, by admission id, in one query whatever the number of stays: the latest by
     * when it was scored, the later entry of two at the same minute, with when it was entered (a fall written up after
     * that was not on record for it). Callers read it inside DoseSlots::safely(), so a database not given the scores
     * yet loses only what is read from them.
     *
     * @param  list<int>  $ids
     * @return array<int, AdmissionScore>
     */
    public static function latestScores(array $ids): array
    {
        if ($ids === []) {
            return [];
        }

        return AdmissionScore::query()->from('admission_scores as s')
            ->whereIn('s.admission_id', $ids)->where('s.scale', 'morse')
            ->whereNotExists(fn ($q) => $q->selectRaw('1')->from('admission_scores as t')
                ->whereColumn('t.admission_id', 's.admission_id')->where('t.scale', 'morse')
                ->where(fn ($newer) => $newer->whereColumn('t.scored_at', '>', 's.scored_at')
                    ->orWhere(fn ($same) => $same->whereColumn('t.scored_at', 's.scored_at')->whereColumn('t.id', '>', 's.id'))))
            ->get(['s.id', 's.admission_id', 's.scored_at', 's.total', 's.band', 's.occasion', 's.scored_by', 's.created_at'])
            ->keyBy(fn (AdmissionScore $s) => (int) $s->admission_id)->all();
    }

    /**
     * A stay's latest score as the case header and the IPD list carry it (Admission.fall_risk): band, total and when;
     * null when it has none, which is never read as low.
     *
     * @return array{band: string, total: int, scored_at: string}|null
     */
    public static function riskOut(?AdmissionScore $score): ?array
    {
        if ($score === null || $score->scored_at === null) {
            return null;
        }

        return ['band' => (string) $score->band, 'total' => (int) $score->total, 'scored_at' => $score->scored_at->format('Y-m-d H:i')];
    }

    /**
     * The vitals line in words, the same on the Ward card (wardDue.ts) and in To do: what was not recorded, since when,
     * and, when rounds since then held only part of temperature, pulse and breathing rate, what is still missing (or
     * that the three were never taken together) and what the latest round did hold. "Vitals not recorded since 6:10 AM
     * · last by Sample Nurse A"; "Temperature not recorded since 6:10 AM (10:00 AM round: BP, pulse, RR, SpO₂)";
     * "Temperature, pulse and RR not taken together since 6:10 AM (1:40 PM round: RR)"; "Vitals not recorded since
     * admission at 9:00 AM" ("… yesterday at 9:00 AM"); "Vitals not recorded since the case was reopened at 9:00 AM".
     *
     * @param  array<string, mixed>  $vitals  one bed's vitals from ward()
     */
    public static function vitalsWords(array $vitals, ?string $admittedAt, string $today): string
    {
        $reopened = $vitals['reopened_at'] ?? null;
        $since = match (true) {
            $vitals['last_at'] !== null => self::said(CarbonImmutable::parse($vitals['last_at']), $today),
            $reopened !== null => 'the case was reopened '.self::saidAt(CarbonImmutable::parse($reopened), $today),
            default => 'admission'.($admittedAt ? ' '.self::saidAt(CarbonImmutable::parse($admittedAt), $today) : ''),
        };
        $partial = $vitals['latest_partial'] ?? null;
        $words = fn (array $keys) => array_map(fn (string $key) => self::READING_WORDS[$key] ?? $key, $keys);
        if (is_array($partial)) {
            $round = ' ('.self::said(CarbonImmutable::parse($partial['at']), $today).' round: '.implode(', ', $words($partial['readings'])).')';
            if ($vitals['missing'] !== []) {
                return ucfirst(self::listed($words($vitals['missing']))).' not recorded since '.$since.$round;
            }
            if ($vitals['apart'] ?? false) {
                return ucfirst(self::listed($words(AdmissionVital::ROUND_NEEDS))).' not taken together since '.$since.$round;
            }
        }

        return 'Vitals not recorded since '.$since.($vitals['by'] ? ' · last by '.$vitals['by'] : '');
    }

    /** A moment as the lines say it: "9:45 AM"; "yesterday 11:40 PM" or "27 Nov 9:45 AM" when it is not today. */
    public static function said(CarbonInterface $at, string $today): string
    {
        $day = $at->format('Y-m-d');
        $before = $day === $today ? '' : ($day === CarbonImmutable::parse($today)->subDay()->format('Y-m-d') ? 'yesterday ' : $at->format('j M').' ');

        return $before.$at->format('g:i A');
    }

    /** The same after a word: "at 9:45 AM"; "yesterday at 11:40 PM"; "on 27 Nov at 9:45 AM". */
    public static function saidAt(CarbonInterface $at, string $today): string
    {
        $day = $at->format('Y-m-d');
        $before = $day === $today ? '' : ($day === CarbonImmutable::parse($today)->subDay()->format('Y-m-d') ? 'yesterday ' : 'on '.$at->format('j M').' ');

        return $before.'at '.$at->format('g:i A');
    }

    /** "a", "a and b", "a, b and c". */
    public static function listed(array $words): string
    {
        $words = array_values($words);
        $last = array_pop($words);

        return $words === [] ? (string) $last : implode(', ', $words).' and '.$last;
    }

    // ---- The reads, one query (or two) for each fact, whatever the number of beds ----

    /**
     * Each stay's last round with temperature, pulse and breathing rate together, its latest row with any TPR reading
     * (with the readings of every row at that moment), and when each of temperature, pulse and breathing rate was last
     * charted, in any row. A sugar-, urine- or pain-only row is no round.
     *
     * @param  list<int>  $ids
     * @return array<int, array{full?: array{at: CarbonImmutable, by: ?int}, latest?: array{at: CarbonImmutable, readings: list<string>, full: bool}, each?: array<string, CarbonImmutable|null>}>
     */
    private static function vitalRows(array $ids): array
    {
        $t = 'admission_vitals';
        $full = AdmissionVital::query()->whereIn("{$t}.admission_id", $ids);
        foreach (AdmissionVital::ROUND_NEEDS as $column) {
            $full->whereNotNull("{$t}.{$column}");
        }
        $fullAt = $full->groupBy("{$t}.admission_id")->selectRaw("{$t}.admission_id as stay, MAX({$t}.recorded_at) as latest")->pluck('latest', 'stay')->all();
        // Grouped by the stay alone, each reading's latest time beside the latest of any: one query, as strict MySQL allows.
        $each = implode(', ', array_map(fn (string $c) => "MAX(CASE WHEN {$t}.{$c} IS NOT NULL THEN {$t}.recorded_at END) as {$c}_at", AdmissionVital::ROUND_NEEDS));
        $tpr = AdmissionVital::query()->whereIn("{$t}.admission_id", $ids)
            ->where(function (Builder $q) use ($t) {
                foreach (AdmissionVital::TPR_READINGS as $column) {
                    $q->orWhereNotNull("{$t}.{$column}");
                }
            })
            ->groupBy("{$t}.admission_id")->selectRaw("{$t}.admission_id as stay, MAX({$t}.recorded_at) as latest, {$each}")->toBase()->get()
            ->keyBy(fn (object $row) => (int) $row->stay);
        $tprAt = $tpr->map(fn (object $row) => $row->latest)->all();
        $times = array_values(array_unique(array_map('strval', [...array_values($fullAt), ...array_values($tprAt)])));
        $rows = $times === [] ? collect() : AdmissionVital::query()->whereIn("{$t}.admission_id", $ids)->whereIn("{$t}.recorded_at", $times)->orderBy("{$t}.id")
            ->get(array_map(fn (string $c) => "{$t}.{$c}", ['id', 'admission_id', 'recorded_at', 'recorded_by', ...AdmissionVital::TPR_READINGS]));

        $out = [];
        foreach ($ids as $id) {
            $mine = $rows->filter(fn (AdmissionVital $r) => (int) $r->admission_id === $id);
            $at = $fullAt[$id] ?? null;
            if ($at !== null) {
                $row = $mine->filter(fn (AdmissionVital $r) => self::sameMoment($r->recorded_at, (string) $at) && self::readingsOf($r, AdmissionVital::ROUND_NEEDS) === AdmissionVital::ROUND_NEEDS)->last();
                if ($row instanceof AdmissionVital) {
                    $out[$id]['full'] = ['at' => CarbonImmutable::instance($row->recorded_at), 'by' => $row->recorded_by === null ? null : (int) $row->recorded_by];
                }
            }
            $at = $tprAt[$id] ?? null;
            if ($at !== null) {
                $there = $mine->filter(fn (AdmissionVital $r) => self::sameMoment($r->recorded_at, (string) $at));
                if ($there->isNotEmpty()) {
                    $held = [];
                    foreach ($there as $row) {
                        $held = array_merge($held, self::heldReadings($row));
                    }
                    $held = array_values(array_intersect(array_keys(self::READING_WORDS), $held));
                    $out[$id]['latest'] = [
                        'at' => CarbonImmutable::instance($there->first()->recorded_at), 'readings' => $held,
                        'full' => $there->contains(fn (AdmissionVital $r) => self::readingsOf($r, AdmissionVital::ROUND_NEEDS) === AdmissionVital::ROUND_NEEDS),
                    ];
                }
            }
            $last = $tpr->get($id);
            if ($last !== null) {
                foreach (AdmissionVital::ROUND_NEEDS as $c) {
                    $out[$id]['each'][$c] = self::moment($last->{"{$c}_at"});
                }
            }
        }

        return $out;
    }

    /**
     * What the fall-risk score's reasons are read from: each stay's latest score, its bed moves (through
     * AdmissionBed::joined(), so the doubled rows written until 29 Nov 2026 are no move, nor a reopening into the same
     * bed), and the falls and operation notes of its notes. Null when any of them could not be read.
     *
     * @param  list<int>  $ids
     * @return array{scores: array<int, AdmissionScore>, moves: array<int, list<array{at: CarbonImmutable, to: string}>>, falls: array<int, list<array{at: CarbonImmutable, written: CarbonImmutable|null}>>, operations: array<int, list<CarbonImmutable>>}|null
     */
    private static function fallInputs(array $ids): ?array
    {
        $scores = DoseSlots::safely(fn () => self::latestScores($ids), null);
        $moves = DoseSlots::safely(fn () => self::moves($ids), null);
        $events = DoseSlots::safely(fn () => self::fallsAndOperations($ids), null);
        if ($scores === null || $moves === null || $events === null) {
            return null;
        }

        return ['scores' => $scores, 'moves' => $moves] + $events;
    }

    /**
     * @param  list<int>  $ids
     * @return array<int, list<array{at: CarbonImmutable, to: string}>>
     */
    private static function moves(array $ids): array
    {
        $rows = AdmissionBed::query()->whereIn('admission_beds.admission_id', $ids)
            ->orderBy('admission_beds.admission_id')->orderBy('admission_beds.from_at')->orderBy('admission_beds.id')
            ->get(['admission_beds.id', 'admission_beds.admission_id', 'admission_beds.bed_id', 'admission_beds.ward', 'admission_beds.room', 'admission_beds.bed_no', 'admission_beds.from_at', 'admission_beds.to_at']);
        $moves = [];
        $last = [];
        foreach (AdmissionBed::joined($rows) as $row) {
            $stay = (int) $row->admission_id;
            $bed = $row->bed_id ? 'bed '.$row->bed_id : 'at '.mb_strtolower(trim($row->ward.'|'.$row->room.'|'.$row->bed_no));
            if (isset($last[$stay]) && $last[$stay] !== $bed && $row->from_at !== null) {
                $moves[$stay][] = ['at' => CarbonImmutable::instance($row->from_at), 'to' => Bed::label($row->ward, $row->room, $row->bed_no)];
            }
            $last[$stay] = $bed;
        }

        return $moves;
    }

    /**
     * Each stay's recorded falls (a nursing note's "Patient fell", at the fall's own time, with when it was put on
     * record: a fall is often written up hours after it, or ticked later on a note written before) and its operation
     * notes (by the time each note gives), oldest first. A fall recorded on more than one note (the same stay, the same
     * minute) is one fall, on record from the first.
     *
     * @param  list<int>  $ids
     * @return array{falls: array<int, list<array{at: CarbonImmutable, written: CarbonImmutable|null}>>, operations: array<int, list<CarbonImmutable>>}
     */
    private static function fallsAndOperations(array $ids): array
    {
        $t = 'admission_notes';
        $rows = AdmissionNote::query()->whereIn("{$t}.admission_id", $ids)
            ->where(fn (Builder $q) => $q->whereNotNull("{$t}.fell_at")->orWhere("{$t}.kind", 'ot'))
            ->get(["{$t}.id", "{$t}.admission_id", "{$t}.kind", "{$t}.noted_at", "{$t}.fell_at", "{$t}.fell_noted_at", "{$t}.created_at"]);
        $falls = [];
        $operations = [];
        foreach ($rows as $note) {
            if ($note->fell_at !== null) {
                $at = CarbonImmutable::instance($note->fell_at);
                // When the fall was put on record, or, for one recorded before that was kept, when its note was written;
                // never when the note's words were last saved: mending a note does not record its fall again.
                $written = self::moment($note->fell_noted_at) ?? self::moment($note->created_at);
                $stay = (int) $note->admission_id;
                $first = $falls[$stay][self::minute($at)] ?? null;
                // Recorded again on another note, it is the same fall, on record from the first record (one with no time
                // counts as first: nothing says it came later).
                if ($first === null || ($first['written'] !== null && ($written === null || $written->lt($first['written'])))) {
                    $falls[$stay][self::minute($at)] = ['at' => $at, 'written' => $written];
                }
            }
            if ($note->kind === 'ot' && $note->noted_at !== null) {
                $operations[(int) $note->admission_id][] = CarbonImmutable::instance($note->noted_at);
            }
        }
        $falls = array_map(function (array $list) {
            usort($list, fn (array $x, array $y) => $x['at'] <=> $y['at']);

            return $list;
        }, $falls);
        $operations = array_map(function (array $list) {
            usort($list, fn (CarbonImmutable $x, CarbonImmutable $y) => $x <=> $y);

            return $list;
        }, $operations);

        return ['falls' => $falls, 'operations' => $operations];
    }

    /**
     * The nursing notes marked as a handover in the last TAKE_LOOK_HOURS, of these stays: the current handover's notes
     * and those still to be taken. Read whole, as the fingerprint compares what each says now with what was taken.
     *
     * @param  list<int>  $ids
     * @return Collection<int, AdmissionNote>
     */
    private static function handoverNotes(array $ids, CarbonImmutable $now): Collection
    {
        $t = 'admission_notes';

        return AdmissionNote::query()->whereIn("{$t}.admission_id", $ids)->where("{$t}.kind", 'nursing')
            ->whereNotNull("{$t}.handover_for")->where("{$t}.handover_for", '>=', $now->subHours(self::TAKE_LOOK_HOURS)->format('Y-m-d H:i:s'))
            ->orderBy("{$t}.handover_for")->orderBy("{$t}.id")
            ->get(array_map(fn (string $c) => "{$t}.{$c}", ['id', 'admission_id', 'kind', 'noted_at', 'body', 'details', 'fell_at', 'created_by', 'updated_by', 'handover_for', 'handover_kind', 'handover_at', 'taken_by', 'taken_at', 'taken_mark']));
    }

    /**
     * The shift handover notes of the last TAKE_LOOK_HOURS on every stay admitted now or gone home within them, for who
     * gave and who took each (never what they say), in one query whatever the number of stays. The stays are named by a
     * subquery, so the notes are found by their (stay, handover) index.
     *
     * @return Collection<int, AdmissionNote>
     */
    private static function shiftNotes(CarbonImmutable $now): Collection
    {
        $t = 'admission_notes';
        $from = $now->subHours(self::TAKE_LOOK_HOURS)->format('Y-m-d H:i:s');

        return AdmissionNote::query()
            ->whereIn("{$t}.admission_id", fn ($stays) => $stays->select('admissions.id')->from('admissions')
                ->where(fn ($q) => $q->where('admissions.status', 'admitted')->orWhere('admissions.discharged_at', '>=', $from)))
            ->where("{$t}.kind", 'nursing')->whereNotNull("{$t}.handover_for")->where("{$t}.handover_for", '>=', $from)
            ->where(fn (Builder $q) => $q->whereNull("{$t}.handover_kind")->orWhere("{$t}.handover_kind", 'shift'))
            ->get(array_map(fn (string $c) => "{$t}.{$c}", ['handover_for', 'handover_kind', 'created_by', 'taken_by']));
    }

    /**
     * The names of everyone the lines name (who recorded a round, who scored, who gave and who took a handover), in one
     * query. A name that cannot be read is left out, never a reason to fail a fact.
     *
     * @return array<int, string>
     */
    private static function names(?array $vitals, ?array $fall, ?Collection $notes): array
    {
        $people = [];
        foreach ($vitals ?? [] as $stay) {
            $people[] = $stay['full']['by'] ?? null;
        }
        foreach ($fall['scores'] ?? [] as $score) {
            $people[] = $score->scored_by;
        }
        foreach ($notes ?? [] as $note) {
            $people[] = $note->created_by;
            $people[] = $note->taken_by;
        }
        $people = array_values(array_unique(array_map('intval', array_filter($people, fn ($id) => $id !== null && (int) $id > 0))));

        return $people === [] ? [] : DoseSlots::safely(fn () => User::query()->whereIn('id', $people)->pluck('name', 'id')->map(fn ($name) => (string) $name)->all(), []);
    }

    // ---- Each stay ----

    /**
     * @param  array{full?: array{at: CarbonImmutable, by: ?int}, latest?: array{at: CarbonImmutable, readings: list<string>, full: bool}, each?: array<string, CarbonImmutable|null>}  $rows
     * @param  array<string, mixed>  $settings
     * @param  array<int, string>  $names
     * @return array<string, mixed>
     */
    private static function vitalsOf(Admission $a, array $rows, CarbonImmutable $now, array $settings, array $names): array
    {
        $hours = self::number($settings, 'vitals_hours');
        $admitted = self::moment($a->admitted_at) ?? $now;
        $reopened = self::moment($a->getAttribute('reopened_at'));
        $isReopened = $reopened !== null && $reopened->gt($admitted);
        // The stay as it is now began at the admission, or at the reopening: what was recorded before it counts no more.
        $start = $isReopened ? $reopened : $admitted;
        $round = isset($rows['full']) && $rows['full']['at']->gte($start) ? $rows['full'] : null;
        // The hours run from the last such round, or from when the stay was entered (a back-dated admission is not late
        // the moment it is entered), or from the reopening, whichever is latest.
        $base = self::latestOf([$round['at'] ?? null, self::entered($a), $isReopened ? $reopened : null]) ?? $now;
        $since = $round['at'] ?? $start;
        $latest = $rows['latest'] ?? null;
        $partial = $latest !== null && ! $latest['full'] && $latest['at']->gt($since) ? $latest : null;
        // What of temperature, pulse and breathing rate has not been charted in any row since: one charted in an earlier
        // round since is not missing. When none is, the three were charted, but never together in one round.
        $missing = $partial === null ? [] : array_values(array_filter(AdmissionVital::ROUND_NEEDS, function (string $c) use ($rows, $since) {
            $at = $rows['each'][$c] ?? null;

            return $at === null || ! $at->gt($since);
        }));

        return [
            // The last round's time; with none since a reopening, the reopening apart, so it is never read as a round.
            'last_at' => $round !== null ? self::fmt($round['at']) : null,
            'reopened_at' => $round === null && $isReopened ? self::fmt($reopened) : null,
            'by' => $round !== null && $round['by'] !== null ? ($names[$round['by']] ?? null) : null,
            'due_at' => self::fmt($base->addHours($hours)),
            'late_from' => self::fmt($base->addHours($hours)->addMinutes(60)),
            'urgent_from' => self::fmt($base->addHours(2 * $hours)),
            'missing' => $missing,
            'apart' => $partial !== null && $missing === [],
            'latest_partial' => $partial === null ? null : ['at' => self::fmt($partial['at']), 'readings' => $partial['readings']],
        ];
    }

    /**
     * What makes the stay's fall-risk score due: never scored since the admission (or the reopening), the daily score,
     * a bed move, a fall or an operation note since the last score. The line is listed from `due_from` (the first score
     * after its own grace), pressing from `urgent_from` (a fall at once; otherwise the first handover at least the
     * first-score hours after it fell due, by which the shift should have scored it), worded by `why`. `asked` is the
     * reason a score saved now is filed under, or null when nothing made one due.
     *
     * @param  array<string, mixed>  $fall  fallInputs()
     * @param  array<string, mixed>  $settings
     * @param  array<int, string>  $names
     * @return array<string, mixed>
     */
    private static function fallRiskOf(Admission $a, array $fall, CarbonImmutable $now, array $settings, array $names): array
    {
        $id = (int) $a->id;
        $today = $now->format('Y-m-d');
        $first = self::number($settings, 'fall_risk_first_hours');
        $every = self::number($settings, 'fall_risk_hours');
        $admitted = self::moment($a->admitted_at) ?? $now;
        $reopened = self::moment($a->getAttribute('reopened_at'));
        $isReopened = $reopened !== null && $reopened->gt($admitted);
        $score = $fall['scores'][$id] ?? null;
        $scoredAt = $score instanceof AdmissionScore ? self::moment($score->scored_at) : null;
        // A score from before the case was reopened does not count: the reopened case is assessed afresh.
        $anchor = $scoredAt !== null && (! $isReopened || self::minute($scoredAt) >= self::minute($reopened)) ? $scoredAt : null;
        $start = $isReopened ? $reopened : $admitted;

        $reasons = [];
        if ($anchor === null) {
            $due = self::latestOf([self::entered($a), $isReopened ? $reopened : null])->addHours($first);
            $reasons[] = [
                'occasion' => $isReopened ? 'reopened' : 'admission', 'asked_from' => $start, 'due_from' => $due, 'urgent_from' => self::handoverAtOrAfter($due, $settings),
                'why' => $isReopened ? 'Not assessed since the case was reopened '.self::saidAt($reopened, $today) : 'Not assessed since admission '.self::saidAt($admitted, $today),
            ];
        } else {
            $daily = $anchor->addHours($every);
            $reasons[] = ['occasion' => 'daily', 'asked_from' => $daily, 'due_from' => $daily, 'urgent_from' => self::handoverAtOrAfter($daily->addHours($first), $settings), 'why' => 'Due again: last scored '.self::saidAt($anchor, $today).' (daily)'];
            foreach ($fall['moves'][$id] ?? [] as $move) {
                if (self::after($move['at'], $anchor, $now)) {
                    $reasons[] = ['occasion' => 'moved', 'asked_from' => $move['at'], 'due_from' => $move['at'], 'urgent_from' => self::handoverAtOrAfter($move['at']->addHours($first), $settings), 'why' => 'Due again: moved to '.$move['to'].' '.self::saidAt($move['at'], $today)];
                }
            }
            foreach ($fall['operations'][$id] ?? [] as $at) {
                if (self::after($at, $anchor, $now)) {
                    $reasons[] = ['occasion' => 'operation', 'asked_from' => $at, 'due_from' => $at, 'urgent_from' => self::handoverAtOrAfter($at->addHours($first), $settings), 'why' => 'Due again: after an operation (OT note '.self::saidAt($at, $today).')'];
                }
            }
        }
        // A fall since the last score (or, with none, since the stay began) makes it due at once, and pressing. So does a
        // fall timed before the last score but put on record after that score was entered, which the score could not
        // count: due, and pressing, from when it was put on record (never a later change of its note's words).
        $entered = $score instanceof AdmissionScore ? (self::moment($score->created_at) ?? $scoredAt) : null;
        foreach ($fall['falls'][$id] ?? [] as ['at' => $at, 'written' => $written]) {
            if (self::after($at, $anchor ?? $start, $now)) {
                $reasons[] = [
                    'occasion' => 'fall', 'asked_from' => $at, 'due_from' => $at, 'urgent_from' => $at,
                    'why' => $anchor !== null ? 'Due again: fell '.self::saidAt($at, $today) : 'Fell '.self::saidAt($at, $today).'; not assessed since '.($isReopened ? 'the case was reopened ' : 'admission ').self::saidAt($start, $today),
                ];
            } elseif ($anchor !== null && $entered !== null && $written !== null && $written->gt($entered) && $written->lte($now)
                && self::minute($at) <= self::minute($anchor) && self::minute($at) >= self::minute($start)) {
                $reasons[] = [
                    'occasion' => 'fall', 'asked_from' => $written, 'due_from' => $written, 'urgent_from' => $written,
                    'why' => 'Due again: fell '.self::saidAt($at, $today).' (recorded '.self::said($written, $today).', after the last score)',
                ];
            }
        }

        // There is always a reason waiting: the first score, or the next daily one.
        $main = self::firstReason($reasons) ?? $reasons[0];
        $asked = self::firstReason(array_values(array_filter($reasons, fn (array $r) => $r['asked_from']->lte($now))));
        $by = $score instanceof AdmissionScore && $score->scored_by !== null ? ($names[(int) $score->scored_by] ?? null) : null;

        return [
            'band' => $score instanceof AdmissionScore ? (string) $score->band : null,
            'total' => $score instanceof AdmissionScore ? (int) $score->total : null,
            'scored_at' => $scoredAt !== null ? self::fmt($scoredAt) : null,
            'by' => $by,
            // Listed from the first of its reasons, pressing from the first that presses; the reason named is the main one.
            'due_from' => self::fmt(collect($reasons)->map(fn (array $r) => $r['due_from'])->min()),
            'urgent_from' => self::fmt(collect($reasons)->map(fn (array $r) => $r['urgent_from'])->min()),
            'occasion' => $main['occasion'],
            'why' => $main['why'],
            'asked' => $asked === null ? null : ['occasion' => $asked['occasion'], 'why' => $asked['why']],
        ];
    }

    /**
     * The handover whose line is open now for this bed, with its notes for that time, and the bed's handover notes still
     * to be taken (not taken, or changed after they were taken), each until its own end.
     *
     * @param  Collection<int, AdmissionNote>  $notes  this stay's marked notes
     * @param  array<string, CarbonImmutable>|null  $current  NursingTimes::current()
     * @param  array<string, mixed>  $settings
     * @param  array<int, string>  $names
     * @return array{handover: array<string, mixed>|null, to_take: list<array<string, mixed>>}
     */
    private static function handoverOf(Admission $a, Collection $notes, ?array $current, CarbonImmutable $now, array $settings, array $names): array
    {
        $handover = null;
        if ($current !== null) {
            $at = $current['at'];
            // A stay is asked for once it has been entered (or reopened) half an hour: from 8:10 PM for one admitted at
            // 7:40 PM, and never at all for one entered after its handover's line has closed.
            $opens = self::latestOf([$current['opens_at'], self::askedFrom($a)]);
            if ($opens->lt($current['write_until'])) {
                $written = $notes->filter(fn (AdmissionNote $n) => self::isShift($n) && self::minute(self::moment($n->handover_for)) === self::minute($at));
                $handover = [
                    'for' => self::fmt($at), 'opens_at' => self::fmt($opens), 'write_until' => self::fmt($current['write_until']), 'urgent_from' => self::fmt($at),
                    'until' => self::fmt($current['next_opens_at']), 'written' => $written->map(fn (AdmissionNote $n) => self::noteOut($n, $settings, $names))->values()->all(),
                ];
            }
        }
        $toTake = $notes->filter(function (AdmissionNote $n) use ($now, $settings) {
            $for = self::moment($n->handover_for);

            return $for !== null && $now->lt(NursingTimes::takeUntil($for, $settings)) && ($n->taken_at === null || self::changed($n));
        });

        return ['handover' => $handover, 'to_take' => $toTake->map(fn (AdmissionNote $n) => self::noteOut($n, $settings, $names))->values()->all()];
    }

    /**
     * One handover note as the Ward view carries it.
     *
     * @param  array<string, mixed>  $settings
     * @param  array<int, string>  $names
     * @return array<string, mixed>
     */
    private static function noteOut(AdmissionNote $n, array $settings, array $names): array
    {
        $for = self::moment($n->handover_for);
        $marked = self::moment($n->handover_at) ?? $for;
        $from = $for->subMinutes(NursingTimes::TAKE_EARLY_MINUTES);
        $who = fn ($id) => $id === null ? null : ['id' => (int) $id, 'name' => $names[(int) $id] ?? 'Someone'];

        return [
            'id' => (int) $n->id,
            'kind' => in_array($n->handover_kind, AdmissionNote::HANDOVER_KINDS, true) ? $n->handover_kind : 'shift',
            'for' => self::fmt($for),
            'given_by' => $who($n->created_by),
            'given_at' => self::fmt($marked),
            'taken_by' => $who($n->taken_by),
            'taken_at' => $n->taken_at === null ? null : self::fmt(self::moment($n->taken_at)),
            'changed' => self::changed($n),
            'take_from' => self::fmt($marked->gt($from) ? $marked : $from),
            'urgent_from' => self::fmt($for->addMinutes(self::number($settings, 'handover_take_urgent_minutes'))),
            'until' => self::fmt(NursingTimes::takeUntil($for, $settings)),
        ];
    }

    /**
     * Who gave, and who took, each shift handover (by its time "Y-m-d H:i"), across the ward: with no duty list, a
     * nurse who gave any handover for a time is not asked to take that time's notes, and one who took any is not asked
     * to write them.
     *
     * @param  Collection<int, AdmissionNote>  $notes
     * @return array{0: array<string, list<int>>, 1: array<string, list<int>>}
     */
    private static function shiftHands(Collection $notes): array
    {
        $gave = [];
        $took = [];
        foreach ($notes as $n) {
            $for = self::moment($n->handover_for);
            if (! self::isShift($n) || $for === null) {
                continue;
            }
            $key = self::fmt($for);
            if ($n->created_by !== null) {
                $gave[$key][] = (int) $n->created_by;
            }
            if ($n->taken_by !== null) {
                $took[$key][] = (int) $n->taken_by;
            }
        }

        return [$gave, $took];
    }

    // ---- Helpers ----

    /**
     * The reason named of several: a fall first; otherwise the one listed soonest, the first of OCCASION_ORDER when two
     * fall due together.
     *
     * @param  list<array<string, mixed>>  $reasons
     * @return array<string, mixed>|null
     */
    private static function firstReason(array $reasons): ?array
    {
        if ($reasons === []) {
            return null;
        }
        $falls = array_values(array_filter($reasons, fn (array $r) => $r['occasion'] === 'fall'));
        $from = $falls !== [] ? $falls : $reasons;
        usort($from, fn (array $x, array $y) => [$x['due_from']->getTimestamp(), array_search($x['occasion'], self::OCCASION_ORDER, true)]
            <=> [$y['due_from']->getTimestamp(), array_search($y['occasion'], self::OCCASION_ORDER, true)]);

        return $from[0];
    }

    /** The fall-risk facts as the Ward view carries them (what a new score would be filed under stays here). */
    private static function shown(array $fall): array
    {
        unset($fall['asked']);

        return $fall;
    }

    /** Whether something happened after the last score (to the minute) and by now. */
    private static function after(CarbonImmutable $at, CarbonImmutable $since, CarbonImmutable $now): bool
    {
        return self::minute($at) > self::minute($since) && self::minute($at) <= self::minute($now);
    }

    /** The first handover time at or after a moment, by the handover times in force. */
    private static function handoverAtOrAfter(CarbonImmutable $at, array $settings): CarbonImmutable
    {
        $times = array_values(array_filter((array) ($settings['handover_times'] ?? []), fn ($t) => is_string($t) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $t) === 1));
        if ($times === []) {
            $times = NursingTimes::DEFAULTS['handover_times'];
        }
        sort($times, SORT_STRING);
        foreach ([0, 1, 2] as $days) {
            foreach ($times as $time) {
                [$hours, $minutes] = array_map('intval', explode(':', $time));
                $handover = $at->startOfDay()->addDays($days)->setTime($hours, $minutes);
                if ($handover->gte($at)) {
                    return $handover;
                }
            }
        }

        return $at->addDay();
    }

    /** When a stay was entered: its admission time, or later when it was entered after that (a back-dated admission). */
    private static function entered(Admission $a): CarbonImmutable
    {
        $admitted = self::moment($a->admitted_at);
        $created = self::moment($a->created_at);

        return self::latestOf([$admitted, $created]) ?? CarbonImmutable::now();
    }

    /** From when a stay is asked for its handovers: half an hour after it was entered, or after it was reopened. */
    private static function askedFrom(Admission $a): CarbonImmutable
    {
        $created = self::moment($a->created_at) ?? self::moment($a->admitted_at) ?? CarbonImmutable::now();

        return self::latestOf([$created, self::moment($a->getAttribute('reopened_at'))])->addMinutes(NursingTimes::ENTERED_GRACE_MINUTES);
    }

    /** Only a shift handover is the 8 AM or 8 PM one; a note marked before handovers had kinds is one. */
    private static function isShift(AdmissionNote $n): bool
    {
        return $n->handover_kind === null || $n->handover_kind === 'shift';
    }

    /** Taken, and changed since: what it says now is not what was taken. */
    private static function changed(AdmissionNote $n): bool
    {
        return $n->taken_at !== null && $n->taken_mark !== $n->fingerprint();
    }

    /** @return list<string> the readings of a row, of these columns, in their order */
    private static function readingsOf(AdmissionVital $row, array $columns): array
    {
        return array_values(array_filter($columns, fn (string $c) => $row->getAttribute($c) !== null));
    }

    /** @return list<string> a row's TPR readings by the lines' names (bp for either half of a blood pressure) */
    private static function heldReadings(AdmissionVital $row): array
    {
        $held = [];
        if ($row->bp_systolic !== null || $row->bp_diastolic !== null) {
            $held[] = 'bp';
        }
        foreach (['pulse', 'resp_rate', 'temperature_f', 'spo2'] as $c) {
            if ($row->getAttribute($c) !== null) {
                $held[] = $c;
            }
        }

        return $held;
    }

    private static function sameMoment(mixed $value, string $at): bool
    {
        $moment = self::moment($value);

        return $moment !== null && $moment->format('Y-m-d H:i:s') === CarbonImmutable::parse($at)->format('Y-m-d H:i:s');
    }

    /** @param  array<int, CarbonImmutable|null>  $moments */
    private static function latestOf(array $moments): ?CarbonImmutable
    {
        $kept = array_values(array_filter($moments));
        if ($kept === []) {
            return null;
        }
        usort($kept, fn (CarbonImmutable $x, CarbonImmutable $y) => $y <=> $x);

        return $kept[0];
    }

    private static function moment(mixed $value): ?CarbonImmutable
    {
        if ($value instanceof DateTimeInterface) {
            return CarbonImmutable::instance($value);
        }

        return is_string($value) && $value !== '' ? CarbonImmutable::parse($value) : null;
    }

    private static function minute(?CarbonImmutable $at): string
    {
        return $at === null ? '' : $at->format('Y-m-d H:i');
    }

    private static function fmt(CarbonImmutable $at): string
    {
        return $at->format('Y-m-d H:i');
    }

    /** A number of the settings, or its default. */
    private static function number(array $settings, string $key): int
    {
        $value = $settings[$key] ?? null;

        return is_int($value) ? $value : (int) NursingTimes::DEFAULTS[$key];
    }

    /** @return array<string, mixed> */
    private static function vitalsUnknown(CarbonImmutable $now): array
    {
        $at = self::fmt($now);

        return ['last_at' => null, 'reopened_at' => null, 'by' => null, 'due_at' => $at, 'late_from' => $at, 'urgent_from' => $at, 'missing' => [], 'apart' => false, 'latest_partial' => null];
    }

    /** @return array<string, mixed> */
    private static function fallRiskUnknown(): array
    {
        return ['band' => null, 'total' => null, 'scored_at' => null, 'by' => null, 'due_from' => null, 'urgent_from' => null, 'occasion' => null, 'why' => null];
    }
}
