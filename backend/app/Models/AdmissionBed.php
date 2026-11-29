<?php

namespace App\Models;

use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Collection;

/**
 * One bed a patient occupied during a stay, from when they moved in until they moved out. The ward, room and bed number
 * are kept as they were at the time, so renaming a bed later does not rewrite where a patient was.
 */
#[Fillable(['admission_id', 'bed_id', 'ward', 'room', 'bed_no', 'from_at', 'to_at', 'moved_by'])]
class AdmissionBed extends Model
{
    /**
     * The bed history as people read it. A row that carries on in the same bed from the very moment the row before it
     * ended is the same time in that bed, and reads as one, with when and by whom the patient first went into it. Until
     * 29 Nov 2026 every admission and every bed move wrote such a second row a few seconds after the first. Those rows
     * are left in the database as they were; every screen and report that lists a stay's beds reads them through here.
     * The rows given back are copies for showing, never to be saved.
     *
     * @param  iterable<AdmissionBed>  $rows  each stay's rows together, oldest first
     * @return Collection<int, AdmissionBed>
     */
    public static function joined(iterable $rows): Collection
    {
        $shown = collect();
        foreach ($rows as $row) {
            $last = $shown->last();
            if ($last && (int) $last->admission_id === (int) $row->admission_id && $last->bed_id && (int) $last->bed_id === (int) $row->bed_id
                && $last->to_at && $row->from_at && $last->to_at->equalTo($row->from_at)) {
                $last->to_at = $row->to_at;

                continue;
            }
            $shown->push(clone $row);
        }

        return $shown;
    }

    /**
     * The beds that fall in a period, of every stay that was in a bed at some time in it, read through joined(): all of
     * each such stay's rows are read, so a bed written twice still reads from when the patient first went into it when
     * that was before the period began. Oldest first within each stay.
     *
     * @param  array<int, string>  $with
     * @return Collection<int, AdmissionBed>
     */
    public static function during(CarbonInterface $from, CarbonInterface $to, array $with = []): Collection
    {
        $stays = self::query()->where('from_at', '<=', $to)->where(fn ($q) => $q->whereNull('to_at')->orWhere('to_at', '>=', $from))
            ->distinct()->pluck('admission_id');

        return self::joined(self::query()->whereIn('admission_id', $stays)->with($with)->orderBy('admission_id')->orderBy('from_at')->orderBy('id')->get())
            ->filter(fn (self $s) => $s->from_at->lte($to) && (! $s->to_at || $s->to_at->gte($from)))
            ->values();
    }

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['from_at' => 'datetime:Y-m-d H:i', 'to_at' => 'datetime:Y-m-d H:i'];
    }

    public function bed(): BelongsTo
    {
        return $this->belongsTo(Bed::class);
    }

    public function mover(): BelongsTo
    {
        return $this->belongsTo(User::class, 'moved_by');
    }
}
