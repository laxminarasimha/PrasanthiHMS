<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A certificate, letter or consent form issued to a patient, or one of the admission desk's papers of a stay (the
 * declaration by patient or attendant, and the general consent). A paper keeps in `details` the wording and the answers
 * it was issued with, frozen, and in `language` the language it was issued in.
 */
#[Fillable(['patient_id', 'kind', 'title', 'addressed_to', 'body', 'details', 'language', 'issued_on', 'doctor_id', 'appointment_id', 'admission_id', 'created_by', 'cancelled_at', 'cancelled_by', 'cancel_reason'])]
class PatientDocument extends Model
{
    /** Each kind: what it is called, and the letters its number starts with. */
    public const KINDS = [
        'medical' => ['Medical certificate', 'MC'],
        'fitness' => ['Fitness certificate', 'FC'],
        'referral' => ['Referral letter', 'RL'],
        'consent' => ['Consent form', 'CF'],
        'letter' => ['Letter', 'LT'],
        'declaration' => ['Declaration by patient / attendant', 'DC'],
        'general' => ['General consent', 'GC'],
    ];

    /**
     * The admission desk's papers. They are issued and cancelled only on the IPD case (App\Support\AdmissionPapers),
     * never as a doctor's certificate: no doctor signs them.
     */
    public const PAPER_KINDS = ['declaration', 'general'];

    public static function isPaper(?string $kind): bool
    {
        return in_array($kind, self::PAPER_KINDS, true);
    }

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['issued_on' => 'date:Y-m-d', 'cancelled_at' => 'datetime:Y-m-d H:i', 'details' => 'array'];
    }

    protected static function booted(): void
    {
        static::created(function (PatientDocument $document) {
            $document->doc_no = self::KINDS[$document->kind][1].str_pad((string) $document->id, 5, '0', STR_PAD_LEFT);
            $document->saveQuietly();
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

    public function issuer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function canceller(): BelongsTo
    {
        return $this->belongsTo(User::class, 'cancelled_by');
    }
}
