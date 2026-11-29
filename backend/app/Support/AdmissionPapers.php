<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\Patient;
use App\Models\PatientDocument;
use App\Models\User;
use App\Workforce\Models\Employee;
use DateTimeInterface;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The admission pages of the booklet, filled at the admission desk: the patient's particulars and information record,
 * the declaration of how the bill will be paid, and the general consent. The one writer of the two papers (DC… and
 * GC…, kept as patient documents), of the particulars filled in from the case, of the MLC mark, and of the marks that
 * the pages were printed and signed and filed.
 *
 * A paper is issued once for a stay and is never changed: it is cancelled with a reason and issued again. What the
 * patient or attendant signs on paper is the person's own signature or left thumb impression; nothing here stands for it.
 * "Signed and filed" remembers what each part of the pages said when they were signed, so a later change can be named
 * and the pages printed and signed again. The bed, the room, the discharge and the money are never compared: they
 * change during a stay by design.
 */
final class AdmissionPapers
{
    /** How the bill will be paid, as declared. The screens call them Paying ourselves, Company credit and Insurance. */
    public const PAYMENTS = ['direct', 'company', 'insurance'];

    public const LINES = ConsentWording::LINES;

    /** The declaration lines each answer ticks. The TPA undertaking goes with an insurance policy. */
    public const TICKS = ['insurance' => ['insurance', 'undertaking'], 'company' => ['company'], 'direct' => ['direct']];

    /**
     * The patient as the case page and the admission pages read them. Every loader uses this list, so marks compare like
     * with like. A temporary patient (is_temporary) has no age or sex of their own on record yet.
     */
    public const PATIENT_COLUMNS = [
        'id', 'uhid', 'title', 'name', 'gender', 'date_of_birth', 'mobile', 'mobile_alt', 'address', 'city', 'pincode', 'blood_group', 'allergies',
        'care_of', 'care_of_relation', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality', 'referred_by', 'preferred_language',
        'is_temporary',
    ];

    /** The stay's own facts on the pages, as they are called in the activity log. */
    public const STAY_LABELS = [
        'attendant_name' => 'Attendant name', 'attendant_phone' => 'Attendant phone', 'attendant_relation' => 'Attendant relation',
        'attendant_address' => 'Attendant address', 'attendant_same_address' => 'Attendant at the patient’s address',
        'department' => 'Department', 'referred_by' => 'Referred by',
    ];

    /** The parts of the pages, as a change after signing is named. */
    public const SECTIONS = [
        'patient' => 'Patient details', 'doctor' => 'Doctor and department', 'referral' => 'Referred by', 'attendant' => 'Attendant',
        'mlc' => 'MLC', 'declaration' => 'Payment declaration', 'general' => 'General consent',
    ];

    /** What the pages print about the patient. The other mobile is not printed, so it is not compared. */
    private const PRINTED_PATIENT = [
        'uhid', 'title', 'name', 'gender', 'date_of_birth', 'mobile', 'address', 'city', 'pincode',
        'care_of', 'care_of_relation', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality',
    ];

    /** What the pages ask of the patient's record, as the case page names it when it is blank. */
    private const ASKED_OF_PATIENT = [
        'care_of' => 'Father / husband name', 'care_of_relation' => 'S/o, W/o or D/o', 'mother_name' => 'Mother’s name', 'marital_status' => 'Marital status',
        'occupation' => 'Occupation', 'religion' => 'Religion', 'nationality' => 'Nationality', 'address' => 'Address',
    ];

    private const ASKED_OF_STAY = ['attendant_name' => 'Attendant', 'attendant_relation' => 'Attendant’s relation', 'attendant_address' => 'Attendant’s address', 'attendant_phone' => 'Attendant’s phone'];

    /**
     * What a stay is loaded with for the pages, wherever they are read: the case page, To do and Signed and filed alike.
     *
     * @return list<string>
     */
    public static function with(): array
    {
        return [
            'patient:'.implode(',', self::PATIENT_COLUMNS), 'doctor:id,name,department,signature_text',
            'referralDoctor:id,name,phone,specialization,place', 'documents.issuer:id,name', 'documents.canceller:id,name',
        ];
    }

    /** Who may read the papers: those who read a patient's documents, and IPD staff. The same as before the papers existed. */
    public static function readable(?User $user): bool
    {
        return $user !== null && ($user->allows('canConsult') || $user->allows('canWorkFrontDesk') || $user->allows('canWorkIpd'));
    }

    // ---- Rules ----

    /**
     * The declaration's answers. Under a prefix ("declaration.") the whole declaration may be left out when $optional.
     *
     * @return array<string, list<mixed>>
     */
    public static function declarationRules(string $prefix = '', bool $optional = false): array
    {
        $rules = [
            $prefix.'payment' => [$prefix !== '' && $optional ? 'required_with:'.rtrim($prefix, '.') : 'required', Rule::in(self::PAYMENTS)],
            $prefix.'insurer' => ['nullable', 'required_if:'.$prefix.'payment,insurance', 'string', 'max:150'],
            $prefix.'company' => ['nullable', 'required_if:'.$prefix.'payment,company', 'string', 'max:150'],
            $prefix.'policy_copy' => ['nullable', 'boolean'],
            $prefix.'language' => ['nullable', Rule::in(ConsentWording::LANGUAGES)],
        ];

        return $prefix === '' ? $rules : [rtrim($prefix, '.') => [$optional ? 'nullable' : 'required', 'array']] + $rules;
    }

    /**
     * The general consent's answers: who signs (the patient, or someone for the patient, named), and who explained it.
     *
     * @return array<string, list<mixed>>
     */
    public static function generalRules(string $prefix = ''): array
    {
        $signer = $prefix.'signer';

        return [
            $signer => ['required', Rule::in(['patient', 'representative'])],
            $prefix.'representative' => ['nullable', 'array'],
            $prefix.'representative.name' => ['nullable', "required_if:{$signer},representative", 'string', 'max:150'],
            $prefix.'representative.relation' => ['nullable', "required_if:{$signer},representative", 'string', 'max:50'],
            $prefix.'representative.age' => ['nullable', 'integer', 'between:1,120'],
            $prefix.'representative.gender' => ['nullable', Rule::in(['male', 'female', 'other'])],
            // Empty: they live at the patient's address.
            $prefix.'representative.address' => ['nullable', 'string', 'max:500'],
            $prefix.'representative.phone' => ['nullable', 'string', 'max:20'],
            $prefix.'explained_by' => ['required', 'string', 'min:2', 'max:150'],
            $prefix.'language' => ['nullable', Rule::in(ConsentWording::LANGUAGES)],
        ];
    }

    /** @return array<string, string> */
    public static function messages(string $prefix = ''): array
    {
        $pay = 'Choose how the bill will be paid.';
        $signer = 'Say who signs: the patient, or someone for the patient.';
        $explained = 'Write who explained the consent.';

        return [
            $prefix.'payment.required' => $pay, $prefix.'payment.required_with' => $pay, $prefix.'payment.in' => $pay,
            $prefix.'insurer.required_if' => 'Name the insurance company or TPA, as on the policy.',
            $prefix.'company.required_if' => 'Name the company the patient is on credit with.',
            $prefix.'language.in' => 'Choose English or Telugu.',
            $prefix.'signer.required' => $signer, $prefix.'signer.in' => $signer,
            $prefix.'representative.name.required_if' => 'Write the name of the person signing for the patient.',
            $prefix.'representative.relation.required_if' => 'Say how they are related to the patient.',
            $prefix.'representative.age.between' => 'Give an age between 1 and 120, or leave it empty.',
            $prefix.'representative.gender.in' => 'Choose male, female or other.',
            $prefix.'explained_by.required' => $explained, $prefix.'explained_by.min' => $explained,
        ];
    }

    /**
     * A referring doctor's name is kept in the hospital list's spelling and tied to the list. Nothing else changes.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    public static function stayFields(array $data): array
    {
        return array_key_exists('referred_by', $data) ? array_merge($data, Referral::fields($data['referred_by'])) : $data;
    }

    /**
     * The stay's facts on the pages as a change to them is told apart for the activity log. The attendant's yes-or-no
     * answer is compared as a word, so "not asked" and "no" are two different answers.
     *
     * @return array<string, mixed>
     */
    public static function stayFacts(Admission $admission): array
    {
        $facts = $admission->only(array_keys(self::STAY_LABELS));
        $facts['attendant_same_address'] = match ($admission->attendant_same_address) {
            true => 'yes',
            false => 'no',
            default => null,
        };

        return $facts;
    }

    // ---- The papers ----

    /**
     * Issues the declaration or the general consent of a stay, from the hospital's wording now, with the answers given.
     * Refused while the stay already has one that is not cancelled. Dated from the admission day to today; at admission
     * it carries the admission time.
     *
     * @param  array<string, mixed>  $answers  as validated by declarationRules() or generalRules()
     */
    public static function issue(Admission $admission, string $kind, array $answers, User $by, string $language = 'en', ?string $issuedOn = null, ?Carbon $at = null): PatientDocument
    {
        abort_unless(PatientDocument::isPaper($kind), 404);

        return DB::transaction(function () use ($admission, $kind, $answers, $by, $language, $issuedOn, $at) {
            // Held until saved, so two presses at once issue one paper.
            $stay = Admission::whereKey($admission->id)->lockForUpdate()->firstOrFail();
            if ($live = self::live($stay, $kind)) {
                throw ValidationException::withMessages(['kind' => 'This stay already has a '.lcfirst(PatientDocument::KINDS[$kind][0]).", {$live->doc_no}. Cancel it, with the reason, to record it again."]);
            }
            $day = $issuedOn ? Carbon::parse($issuedOn)->startOfDay() : today();
            if ($day->lt($stay->admitted_at->copy()->startOfDay())) {
                throw ValidationException::withMessages(['issued_on' => 'A paper of this stay cannot be dated before the admission on '.$stay->admitted_at->format('j M Y').'.']);
            }
            if ($day->gt(today())) {
                throw ValidationException::withMessages(['issued_on' => 'A paper cannot be dated in the future.']);
            }

            $texts = ConsentWording::texts($kind, $language);
            $staff = ['name' => $by->name, 'employee_no' => Employee::withoutGlobalScopes()->where('user_id', $by->id)->value('employee_no')];
            $issuedAt = $at ? $at->format('Y-m-d H:i') : ($day->isToday() ? now()->format('Y-m-d H:i') : $day->toDateString());
            $details = $kind === 'declaration' ? self::declaration($texts, $answers, $staff, $issuedAt) : self::general($texts, $answers, $by, $staff, $issuedAt);

            $document = PatientDocument::create([
                'patient_id' => $stay->patient_id, 'admission_id' => $stay->id, 'kind' => $kind, 'title' => PatientDocument::KINDS[$kind][0],
                'body' => self::plain($kind, $details), 'details' => $details, 'language' => $language, 'issued_on' => $day->toDateString(),
                // No doctor signs these papers.
                'doctor_id' => null, 'created_by' => $by->id,
            ])->fresh();
            AuditLog::record('paper.issued', $stay->patient_id, $document, "{$document->doc_no} {$document->title} · IPD {$stay->ipd_no} · ".self::summary($kind, $details), $by);

            return $document;
        });
    }

    /** Cancels a paper of this stay, with the reason. It stays on record, marked cancelled; a new one can then be issued. */
    public static function cancel(Admission $admission, PatientDocument $document, string $reason, User $by): void
    {
        abort_unless((int) $document->admission_id === $admission->id && PatientDocument::isPaper($document->kind), 404);

        DB::transaction(function () use ($admission, $document, $reason, $by) {
            $paper = PatientDocument::whereKey($document->id)->lockForUpdate()->firstOrFail();
            if ($paper->cancelled_at) {
                throw ValidationException::withMessages(['reason' => 'This paper was already cancelled.']);
            }
            $paper->update(['cancelled_at' => now(), 'cancelled_by' => $by->id, 'cancel_reason' => $reason]);
            AuditLog::record('paper.cancelled', $admission->patient_id, $paper, "{$paper->doc_no} {$paper->title} · IPD {$admission->ipd_no} · Reason: {$reason}", $by);
        });
    }

    /** The stay's paper of this kind that is not cancelled, if there is one. */
    public static function live(Admission $admission, string $kind): ?PatientDocument
    {
        $documents = $admission->relationLoaded('documents') ? $admission->documents : $admission->documents()->get();

        return $documents->where('kind', $kind)->whereNull('cancelled_at')->sortByDesc('id')->first();
    }

    // ---- The particulars, and the MLC mark ----

    /**
     * Fills in the pages' details from the case: the patient's half on the patient's record (only the booklet's
     * details and the address, never who the patient is or their age), the stay's half on the stay. Only what is sent
     * changes, and each half goes in the activity log under its own record.
     *
     * @param  array<string, mixed>  $patient
     * @param  array<string, mixed>  $stay
     */
    public static function writeParticulars(Admission $admission, array $patient, array $stay, User $by): void
    {
        DB::transaction(function () use ($admission, $patient, $stay, $by) {
            $locked = Admission::whereKey($admission->id)->lockForUpdate()->firstOrFail();
            if ($patient !== []) {
                $record = Patient::findOrFail($locked->patient_id);
                PatientParticulars::relationNeedsName($patient, $record, 'patient.');
                PatientParticulars::write($record, $patient, "From IPD {$locked->ipd_no}: ");
            }
            $stay = array_intersect_key($stay, self::STAY_LABELS);
            if ($stay !== []) {
                $before = self::stayFacts($locked);
                $locked->update(self::stayFields($stay));
                if ($summary = AuditLog::changed(self::STAY_LABELS, $before, self::stayFacts($locked))) {
                    AuditLog::record('ipd.updated', $locked->patient_id, $locked, "IPD {$locked->ipd_no}: {$summary}", $by);
                }
            }
        });
    }

    /**
     * Marks the case medico-legal or not. A first answer needs no reason; changing an answer needs one. Who, when and
     * why are kept on the stay and in the activity log.
     */
    public static function setMlc(Admission $admission, bool $isMlc, ?string $reason, User $by): void
    {
        DB::transaction(function () use ($admission, $isMlc, $reason, $by) {
            $locked = Admission::whereKey($admission->id)->lockForUpdate()->firstOrFail();
            $was = $locked->is_mlc;
            if ($was === $isMlc) {
                throw ValidationException::withMessages(['is_mlc' => $was ? 'This case is already marked MLC.' : 'This case is already marked as not MLC.']);
            }
            $reason = trim((string) $reason);
            if ($was !== null && $reason === '') {
                throw ValidationException::withMessages(['reason' => 'Say why the MLC mark is being changed.']);
            }
            $locked->forceFill(['is_mlc' => $isMlc, 'mlc_changed_at' => now(), 'mlc_changed_by' => $by->id, 'mlc_change_reason' => $was === null ? null : $reason])->save();
            $word = fn (bool $mlc) => $mlc ? 'MLC' : 'not MLC';
            AuditLog::record('ipd.mlc', $locked->patient_id, $locked, "IPD {$locked->ipd_no}: ".($was === null ? 'marked '.$word($isMlc) : 'changed from '.$word($was).' to '.$word($isMlc).'. Reason: '.$reason), $by);
        });
    }

    // ---- Printed, and signed and filed ----

    /** The admission pages were printed. The usual activity line says so. */
    public static function markPrinted(Admission $admission, User $by): void
    {
        Admission::whereKey($admission->id)->firstOrFail()->forceFill(['papers_printed_at' => now(), 'papers_printed_by' => $by->id])->save();
    }

    /**
     * The printed pages were signed (or thumb-marked) by the patient or attendant and filed, or that mark is taken back
     * with a reason. Signing again is refused while nothing has changed since the last time.
     */
    public static function markSigned(Admission $admission, bool $signed, User $by, ?string $reason = null): void
    {
        DB::transaction(function () use ($admission, $signed, $by, $reason) {
            $locked = Admission::whereKey($admission->id)->lockForUpdate()->firstOrFail()->load(self::with());
            if ($signed) {
                if ($locked->papers_signed_at && self::changedSinceSigning($locked) === []) {
                    throw ValidationException::withMessages(['signed' => 'These papers are already marked signed and filed.']);
                }
                $again = $locked->papers_signed_at !== null;
                $locked->forceFill(['papers_signed_at' => now(), 'papers_signed_by' => $by->id, 'papers_signed_hashes' => self::marks($locked)])->save();
                AuditLog::record('ipd.papers_signed', $locked->patient_id, $locked, "IPD {$locked->ipd_no}: admission papers signed and filed".($again ? ' again, after a change' : ''), $by);

                return;
            }
            if (! $locked->papers_signed_at) {
                throw ValidationException::withMessages(['signed' => 'These papers are not marked signed and filed.']);
            }
            $reason = trim((string) $reason);
            if ($reason === '') {
                throw ValidationException::withMessages(['reason' => 'Say why the mark is being taken back.']);
            }
            $locked->forceFill(['papers_signed_at' => null, 'papers_signed_by' => null, 'papers_signed_hashes' => null])->save();
            AuditLog::record('ipd.papers_unsigned', $locked->patient_id, $locked, "IPD {$locked->ipd_no}: signed-and-filed mark taken back. Reason: {$reason}", $by);
        });
    }

    /**
     * What each part of the pages says now, as a short fingerprint. The papers are frozen once issued, so their numbers
     * are enough. Read only from a stay loaded with with().
     *
     * @return array<string, string>
     */
    public static function marks(Admission $admission): array
    {
        $mark = fn (array $values) => sha1((string) json_encode(array_map(fn ($value) => match (true) {
            $value === null => null,
            is_bool($value) => $value ? '1' : '0',
            $value instanceof DateTimeInterface => $value->format('Y-m-d'),
            default => (string) $value,
        }, $values)));
        $patient = $admission->patient;

        return [
            'patient' => $mark(array_map(fn (string $column) => $patient?->getAttribute($column), self::PRINTED_PATIENT)),
            'doctor' => $mark([$admission->doctor_id, $admission->doctor?->name, $admission->department ?: $admission->doctor?->department]),
            'referral' => $mark([$admission->referred_by, $admission->referralDoctor?->phone]),
            'attendant' => $mark([$admission->attendant_name, $admission->attendant_relation, $admission->attendant_address, $admission->attendant_same_address, $admission->attendant_phone]),
            'mlc' => $mark([$admission->is_mlc]),
            'declaration' => $mark([self::live($admission, 'declaration')?->id]),
            'general' => $mark([self::live($admission, 'general')?->id]),
        ];
    }

    /**
     * The parts that have changed since the pages were signed and filed, by name; none when they are not signed.
     *
     * @return list<string>
     */
    public static function changedSinceSigning(Admission $admission): array
    {
        if (! $admission->papers_signed_at) {
            return [];
        }
        $signed = $admission->papers_signed_hashes ?? [];
        $changed = [];
        foreach (self::marks($admission) as $part => $mark) {
            if (($signed[$part] ?? null) !== $mark) {
                $changed[] = self::SECTIONS[$part];
            }
        }

        return $changed;
    }

    /**
     * What is still blank on the pages, and where it is filled in. The relation to the care-of person is asked only
     * once there is a name, and the attendant's relation, address and phone only once there is an attendant. The
     * attendant's own address is not asked when the desk has said they live at the patient's address; a stay where
     * nobody has said so, an older one included, asks for it. A temporary patient's age and sex are asked through the
     * registration, which the case cannot change.
     *
     * @return list<array{key: string, label: string, where: string}>
     */
    public static function missing(Admission $admission): array
    {
        $patient = $admission->patient;
        $missing = [];
        if ($patient?->is_temporary) {
            $missing[] = ['key' => 'age_sex', 'label' => 'Age / Sex (complete the registration)', 'where' => 'patient'];
        }
        foreach (self::ASKED_OF_PATIENT as $key => $label) {
            if ($key === 'care_of_relation' && blank($patient?->care_of)) {
                continue;
            }
            if (blank($patient?->getAttribute($key))) {
                $missing[] = ['key' => $key, 'label' => $label, 'where' => 'patient'];
            }
        }
        foreach (self::ASKED_OF_STAY as $key => $label) {
            if ($key !== 'attendant_name' && blank($admission->attendant_name)) {
                continue;
            }
            if ($key === 'attendant_address' && $admission->attendant_same_address === true) {
                continue;
            }
            if (blank($admission->getAttribute($key))) {
                $missing[] = ['key' => $key, 'label' => $label, 'where' => 'stay'];
            }
        }

        return $missing;
    }

    /**
     * The papers of a stay as the case page and the admission pages print read them. Null for a login that may not
     * read them.
     *
     * @return array<string, mixed>|null
     */
    public static function state(Admission $admission, ?User $viewer): ?array
    {
        if (! self::readable($viewer)) {
            return null;
        }
        $admission->loadMissing([...self::with(), 'papersPrinter:id,name', 'papersSigner:id,name']);
        $papers = $admission->documents->filter(fn (PatientDocument $d) => PatientDocument::isPaper($d->kind))->values();
        $live = [];
        $blank = [];
        foreach (PatientDocument::PAPER_KINDS as $kind) {
            $document = self::live($admission, $kind);
            $live[$kind] = $document ? self::paper($document) : null;
            if (! $document) {
                $blank[$kind] = ConsentWording::blank($kind);
            }
        }

        return [
            'declaration' => $live['declaration'],
            'general' => $live['general'],
            // An object, even with nothing in it.
            'blank' => (object) $blank,
            'cancelled' => $papers->whereNotNull('cancelled_at')->map(fn (PatientDocument $d) => [
                'id' => $d->id, 'doc_no' => $d->doc_no, 'kind' => $d->kind, 'cancel_reason' => $d->cancel_reason,
                'cancelled_at' => $d->cancelled_at?->format('Y-m-d H:i'), 'canceller' => $d->canceller?->only(['id', 'name']),
            ])->values()->all(),
            'missing' => self::missing($admission),
            'printed_at' => $admission->papers_printed_at?->format('Y-m-d H:i'),
            'printed_by' => $admission->papersPrinter?->only(['id', 'name']),
            'signed_at' => $admission->papers_signed_at?->format('Y-m-d H:i'),
            'signed_by' => $admission->papersSigner?->only(['id', 'name']),
            'changed_since_signing' => self::changedSinceSigning($admission),
            'wording' => ConsentWording::state(),
        ];
    }

    // ---- Helpers ----

    /** @return array<string, mixed> */
    private static function paper(PatientDocument $document): array
    {
        return [
            'id' => $document->id, 'doc_no' => $document->doc_no, 'kind' => $document->kind, 'title' => $document->title, 'language' => $document->language ?? 'en',
            'issued_on' => $document->issued_on?->format('Y-m-d'), 'created_at' => $document->created_at?->format('Y-m-d H:i'),
            'issuer' => $document->issuer?->only(['id', 'name']), 'details' => $document->details,
        ];
    }

    /**
     * @param  array<string, mixed>  $texts
     * @param  array<string, mixed>  $answers
     * @param  array{name: string, employee_no: string|null}  $staff
     * @return array<string, mixed>
     */
    private static function declaration(array $texts, array $answers, array $staff, string $issuedAt): array
    {
        $payment = (string) $answers['payment'];
        $name = fn (string $key) => trim((string) ($answers[$key] ?? '')) ?: null;
        $insurer = $payment === 'insurance' ? $name('insurer') : null;
        $company = $payment === 'company' ? $name('company') : null;
        // The copy of the policy is asked only for insurance; unanswered stays unanswered.
        $policy = $payment === 'insurance' && isset($answers['policy_copy']) ? (bool) $answers['policy_copy'] : null;

        return ConsentWording::details('declaration', $texts, ['payment' => $payment, 'insurer' => $insurer, 'company' => $company, 'policy_copy' => $policy],
            ['insurer' => $insurer, 'company' => $company], self::TICKS[$payment], $staff, $issuedAt);
    }

    /**
     * @param  array<string, mixed>  $texts
     * @param  array<string, mixed>  $answers
     * @param  array{name: string, employee_no: string|null}  $staff
     * @return array<string, mixed>
     */
    private static function general(array $texts, array $answers, User $by, array $staff, string $issuedAt): array
    {
        $signer = (string) $answers['signer'];
        $given = is_array($answers['representative'] ?? null) ? $answers['representative'] : [];
        $text = fn (string $key) => trim((string) ($given[$key] ?? '')) ?: null;
        $representative = $signer === 'representative' ? [
            'name' => (string) $text('name'), 'relation' => (string) $text('relation'),
            'age' => isset($given['age']) ? (int) $given['age'] : null, 'gender' => $given['gender'] ?? null,
            'address' => $text('address'), 'phone' => $text('phone'),
        ] : null;
        $explainedBy = trim((string) $answers['explained_by']);
        // Tied to the login only when it names the person issuing it; any other name is kept as written.
        $explainedById = mb_strtolower($explainedBy) === mb_strtolower(trim($by->name)) ? $by->id : null;

        return ConsentWording::details('general', $texts,
            ['signer' => $signer, 'representative' => $representative, 'explained_by' => $explainedBy, 'explained_by_id' => $explainedById],
            ['explained_by' => $explainedBy], [], $staff, $issuedAt);
    }

    /**
     * The paper as plain text, kept as its body for the record.
     *
     * @param  array<string, mixed>  $details
     */
    private static function plain(string $kind, array $details): string
    {
        if ($kind === 'declaration') {
            $lines = array_map(fn (array $line, int $i) => ($line['ticked'] ? '[x] ' : '[ ] ').($i + 1).'. '.$line['text'], $details['lines'], array_keys($details['lines']));

            return implode("\n", $lines)."\n\n".($details['note'] !== '' ? $details['note']."\n\n" : '').$details['closing'];
        }
        $items = array_map(fn (string $item, int $i) => ' '.chr(97 + $i).'. '.$item, $details['items'], array_keys($details['items']));
        $clauses = array_map(fn (string $clause, int $i) => ($i + 2).'. '.$clause, $details['clauses'], array_keys($details['clauses']));

        return implode("\n", ['1. '.$details['intro'], ...$items, ...$clauses])."\n\n".$details['closing']."\n\n".self::summary('general', $details);
    }

    /**
     * What the paper says in a few words, for the activity log.
     *
     * @param  array<string, mixed>  $details
     */
    private static function summary(string $kind, array $details): string
    {
        $answers = $details['answers'];
        if ($kind === 'declaration') {
            return match ($answers['payment']) {
                'insurance' => 'Insurance: '.$answers['insurer'].($answers['policy_copy'] ? ' (policy copy received)' : ' (policy copy not yet received)'),
                'company' => 'Company credit: '.$answers['company'],
                default => 'Paying directly',
            };
        }
        $rep = $answers['representative'];

        return ($rep ? "Signed by {$rep['name']} ({$rep['relation']}) for the patient" : 'Signed by the patient').' · explained by '.$answers['explained_by'];
    }
}
