<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;

/*
 * The MLC change (mlc_changed_*) and the admission pages' printed and signed marks (papers_*) are not fillable: they
 * are set only by App\Support\AdmissionPapers, with forceFill.
 */
#[Fillable([
    'branch_id', 'patient_id', 'doctor_id', 'payer_id', 'bed_id', 'admitted_at', 'discharged_at', 'status', 'reason',
    'auto_bed_charge', 'is_day_care', 'attendant_name', 'attendant_phone', 'aadhaar_no', 'gst_no', 'discharge_summary', 'discount', 'created_by', 'bill_approved_at', 'bill_approved_by', 'consultation_id',
    'attendant_relation', 'attendant_address', 'attendant_same_address', 'department', 'referred_by', 'referral_doctor_id', 'is_mlc',
    'reopened_at', 'dm_item_id',
])]
class Admission extends Model
{
    public const CLOSED_STATUSES = ['discharged', 'lama', 'dama', 'absconded', 'died'];

    protected $appends = ['net', 'due'];

    /**
     * An Aadhaar number is not sent out with lists of cases; only the case screen shows it, to IPD staff. What the
     * admission pages looked like when they were signed is only compared on the server.
     */
    protected $hidden = ['aadhaar_no', 'papers_signed_hashes'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'admitted_at' => 'datetime:Y-m-d H:i', 'discharged_at' => 'datetime:Y-m-d H:i',
            'total' => 'float', 'discount' => 'float', 'paid' => 'float', 'bill_approved_at' => 'datetime:Y-m-d H:i', 'auto_bed_charge' => 'boolean', 'is_day_care' => 'boolean', 'bed_days_done' => 'integer',
            // A medico-legal case. Null until it is answered, and never read as "no".
            'is_mlc' => 'boolean', 'mlc_changed_at' => 'datetime:Y-m-d H:i',
            // Whether the attendant lives at the patient's address, as the desk answered it. Null until it is asked, never read as "yes".
            'attendant_same_address' => 'boolean',
            'papers_printed_at' => 'datetime:Y-m-d H:i', 'papers_signed_at' => 'datetime:Y-m-d H:i', 'papers_signed_hashes' => 'array',
            // When the case was last reopened, by the server's clock; and the health-summary condition someone chose as
            // the diabetes on the diabetic chart (a pointer to it, read live, never a copy).
            'reopened_at' => 'datetime:Y-m-d H:i', 'dm_item_id' => 'integer',
        ];
    }

    protected static function booted(): void
    {
        static::created(function (Admission $admission) {
            // The hospital can choose the letters before the number; cases already made keep theirs.
            $prefix = Setting::group('billing', ['ipd_prefix' => 'IP'])['ipd_prefix'] ?: 'IP';
            $admission->ipd_no = $prefix.str_pad((string) $admission->id, 5, '0', STR_PAD_LEFT);
            $admission->saveQuietly();
        });
    }

    public function patient(): BelongsTo
    {
        return $this->belongsTo(Patient::class);
    }

    public function doctor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'doctor_id');
    }

    public function bed(): BelongsTo
    {
        return $this->belongsTo(Bed::class);
    }

    public function charges(): HasMany
    {
        return $this->hasMany(AdmissionCharge::class)->orderBy('charged_on')->orderBy('id');
    }

    public function payments(): HasMany
    {
        return $this->hasMany(AdmissionPayment::class)->orderBy('id');
    }

    /** Numbered bills made from this case's charges. */
    public function bills(): HasMany
    {
        return $this->hasMany(AdmissionBill::class)->orderBy('id');
    }

    public function notes(): HasMany
    {
        return $this->hasMany(AdmissionNote::class)->orderByDesc('noted_at')->orderByDesc('id');
    }

    public function summary(): HasOne
    {
        return $this->hasOne(DischargeSummary::class);
    }

    /** Who settles the bill when it is not the patient. */
    public function payer(): BelongsTo
    {
        return $this->belongsTo(AdminEntry::class, 'payer_id');
    }

    public function billApprover(): BelongsTo
    {
        return $this->belongsTo(User::class, 'bill_approved_by');
    }

    /** The doctor on the hospital's list who referred the patient for this stay, when one did. */
    public function referralDoctor(): BelongsTo
    {
        return $this->belongsTo(ReferralDoctor::class, 'referral_doctor_id');
    }

    /** Who admitted the patient. */
    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    /** Who last marked or changed the MLC mark after admission. */
    public function mlcChanger(): BelongsTo
    {
        return $this->belongsTo(User::class, 'mlc_changed_by');
    }

    public function papersPrinter(): BelongsTo
    {
        return $this->belongsTo(User::class, 'papers_printed_by');
    }

    public function papersSigner(): BelongsTo
    {
        return $this->belongsTo(User::class, 'papers_signed_by');
    }

    /** Certificates, letters and admission papers issued for this stay, oldest first. */
    public function documents(): HasMany
    {
        return $this->hasMany(PatientDocument::class)->orderBy('id');
    }

    /** Charges less discount. */
    public function getNetAttribute(): float
    {
        return round(max(0, $this->total - $this->discount), 2);
    }

    /** Positive when the patient owes money, negative when advances exceed the bill. */
    public function getDueAttribute(): float
    {
        return round($this->net - $this->paid, 2);
    }

    /**
     * The stay's latest fall-risk score (Morse), by when it was scored. Read only through a query guarded by
     * DoseSlots::safely(), never eagerly with the case: a missing table must lose only the pill, never the case.
     */
    public function fallRisk(): HasOne
    {
        return $this->hasOne(AdmissionScore::class)->ofMany(['scored_at' => 'max', 'id' => 'max'], fn ($query) => $query->where('scale', 'morse'));
    }

    /** Every bed of this stay, in order: where the patient was, from when, until when. */
    public function bedStays(): HasMany
    {
        return $this->hasMany(AdmissionBed::class)->orderBy('from_at')->orderBy('id');
    }

    /**
     * The case as it is this instant, held until the database step it is read in is saved or given up.
     *
     * Anything that changes what a case is charged or has paid holds the case before it reads anything else in its step.
     * MySQL answers every plain read in a step as of the first of them (repeatable read), so totals read after the hold
     * include every charge and payment another request saved before it, and a second save on the same case waits here
     * until the first is done. The sums are never locked themselves: a locked read of lines that do not exist yet also
     * holds the gaps where they would go, which can deadlock with another request adding a line.
     *
     * A request under MoneyInOneStep has its case held by that at the very start; holding it again later in the request
     * only reads it as it is now. The case's own saves outside it (details and discount, discharge, the discharge time)
     * and the daily bed charge hold it first in their own step.
     */
    public static function hold(int $id): self
    {
        return static::whereKey($id)->lockForUpdate()->firstOrFail();
    }

    /** Recomputes the stored totals from the charge and payment rows. The case must be held first (see hold()). */
    public function recalculate(): void
    {
        $this->total = round((float) $this->charges()->sum('amount'), 2);
        $this->paid = round(
            (float) $this->payments()->whereIn('type', ['advance', 'payment'])->sum('amount')
            - (float) $this->payments()->where('type', 'refund')->sum('amount'),
            2
        );
        $this->save();
    }
}
