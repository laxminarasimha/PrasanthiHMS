<?php

namespace App\Models;

use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

#[Fillable([
    'branch_id', 'title', 'name', 'gender', 'date_of_birth', 'dob_estimated', 'is_temporary', 'mobile', 'mobile_alt', 'email',
    'blood_group', 'allergies', 'preferred_language', 'address', 'city', 'pincode', 'care_of', 'care_of_relation', 'mother_name', 'marital_status',
    'occupation', 'religion', 'nationality', 'referred_by', 'referral_doctor_id', 'channel', 'tag', 'existing_id', 'created_by',
])]
class Patient extends Model
{
    use HasFactory;

    public const TITLES = ['Mr', 'Mrs', 'Ms', 'Dr', 'Md', 'Smt', 'Sri', 'Kumari', 'Master', 'Baby'];

    /**
     * How the care-of person is written before the name, as on the admission booklet: son of, wife of, daughter of,
     * care of. S/o and D/o name the father, W/o the husband (careOf() in frontend/src/format.ts reads them so). The
     * same list is in frontend/src/patientDetails.ts; a test on each side pins it.
     */
    public const CARE_OF_RELATIONS = ['S/o', 'W/o', 'D/o', 'C/o'];

    /** Marital status as the booklet asks it (its tick box says "Widow"; Widowed is kept so it is right for a man too). */
    public const MARITAL_STATUSES = ['Single', 'Married', 'Divorced', 'Widowed'];

    /** What each detail is called on screen and in the activity log. */
    public const LABELS = [
        'title' => 'Title', 'name' => 'Name', 'gender' => 'Gender', 'date_of_birth' => 'Date of birth', 'mobile' => 'Mobile', 'mobile_alt' => 'Other mobile',
        'email' => 'Email', 'blood_group' => 'Blood group', 'allergies' => 'Allergies', 'address' => 'Address', 'city' => 'City', 'pincode' => 'PIN code',
        'care_of' => 'Care of', 'care_of_relation' => 'Care-of relation', 'mother_name' => 'Mother’s name', 'marital_status' => 'Marital status',
        'occupation' => 'Occupation', 'religion' => 'Religion', 'nationality' => 'Nationality', 'referred_by' => 'Referred by',
        'channel' => 'How they found us', 'tag' => 'Tag', 'preferred_language' => 'Language', 'existing_id' => 'Old file ID',
    ];

    /** The booklet's patient information record and address: what the IPD case may fill in without the whole registration form. */
    public const PARTICULARS = ['care_of', 'care_of_relation', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality', 'address', 'city', 'pincode'];

    protected $appends = ['age', 'age_label'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'date_of_birth' => 'date:Y-m-d',
            'dob_estimated' => 'boolean',
            'is_temporary' => 'boolean',
        ];
    }

    protected static function booted(): void
    {
        // Patient number: the hospital's own letters if it has set any, then the registration year and month,
        // then a running number (e.g. 2026110042, or PH2026110042). A number once given is never changed.
        static::created(function (Patient $patient) {
            $patient->uhid = self::prefix().$patient->created_at->format('Ym').str_pad((string) $patient->id, 4, '0', STR_PAD_LEFT);
            $patient->saveQuietly();
        });
    }

    /** The letters the hospital puts before each new patient ID; empty when it uses none. */
    public static function prefix(): string
    {
        return (string) (Setting::find('billing')?->value['patient_prefix'] ?? '');
    }

    /**
     * Narrows a search to patients whose ID starts with what was typed. The ID is found with or without the
     * hospital's letters in front, so the desk can type just the number.
     */
    public static function idStarts(Builder $query, string $typed): Builder
    {
        $prefix = self::prefix();

        return $query->where(fn ($w) => $w->where('uhid', 'like', "{$typed}%")->when($prefix !== '', fn ($or) => $or->orWhere('uhid', 'like', "{$prefix}{$typed}%")));
    }

    /** The lasting facts of this patient's health, shown at every visit. */
    public function healthItems(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(PatientHealthItem::class);
    }

    public function getAgeAttribute(): ?int
    {
        return $this->date_of_birth ? (int) $this->date_of_birth->diffInYears(now()) : null;
    }

    /** The age as it is read out: days for a newborn, months for an infant, years after that ("12d", "8m", "34y"). */
    public function getAgeLabelAttribute(): ?string
    {
        if (! $this->date_of_birth) {
            // A temporary patient, or one loaded without a birth date: shown as a dash until it is filled in.
            return array_key_exists('date_of_birth', $this->attributes) ? '—' : null;
        }

        return self::ageLabelOf($this->date_of_birth);
    }

    /** The age of someone born then, as it is read out today ("12d", "8m", "34y"). */
    public static function ageLabelOf(CarbonInterface $born): string
    {
        $days = (int) $born->diffInDays(now());
        $months = (int) $born->diffInMonths(now());

        return match (true) {
            $months < 1 => "{$days}d",
            $months < 24 => "{$months}m",
            default => ((int) $born->diffInYears(now())).'y',
        };
    }
}
