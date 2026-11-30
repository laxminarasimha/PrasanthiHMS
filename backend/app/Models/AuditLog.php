<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Throwable;

/**
 * The record of who opened or changed what. Rows are added and never edited or removed
 * by the app, so the hospital can always answer "who saw this, who changed that".
 */
class AuditLog extends Model
{
    public const UPDATED_AT = null;

    /** Whether a line was written while handling the current request, so the catch-all does not write a second one. */
    public static bool $written = false;

    protected $guarded = [];

    /** What each action is called on screen. */
    public const ACTIONS = [
        'patient.registered' => 'Registered the patient',
        'patient.updated' => 'Changed patient details',
        'patient.opened' => 'Opened the patient page',
        'patient.merged' => 'Merged patient records',
        'history.opened' => 'Opened the case history',
        'visit.opened' => 'Opened a visit',
        'visit.saved' => 'Saved visit notes',
        'visit.completed' => 'Finished a visit',
        'visit.amended' => 'Added an amendment to a visit',
        'health.added' => 'Added to the health summary',
        'health.updated' => 'Changed the health summary',
        'health.removed' => 'Removed from the health summary',
        'allergies.updated' => 'Changed allergies',
        'past.scanned' => 'Scanned old papers',
        'past.ai_read' => 'Sent an old paper to the AI reading service',
        'past.filed' => 'Checked and filed an old paper',
        'past.corrected' => 'Corrected a filed old paper',
        'past.removed' => 'Removed an old paper',
        'past.reader_key' => 'Changed the reading computer set-up',
        'document.issued' => 'Issued a certificate or letter',
        'document.cancelled' => 'Cancelled a certificate or letter',
        'paper.issued' => 'Issued an admission paper',
        'paper.cancelled' => 'Cancelled an admission paper',
        'app.verified' => 'Verified the mobile app account',
        'app.unverified' => 'Withdrew verification of the mobile app account',
        'app.password' => 'Reset the mobile app password',
        'app.active' => 'Switched the mobile app account on or off',
        'app.deleted' => 'Closed their own mobile app account',
        'bill.created' => 'Made a bill',
        'auth.login' => 'Signed in',
        'auth.failed' => 'Tried to sign in and failed',
        'bill.item_added' => 'Added a line to a bill',
        'bill.cancelled' => 'Cancelled a bill',
        'patients.exported' => 'Took the patient list away as a file',
        'bill.item_removed' => 'Removed a line from a bill',
        'bill.payment' => 'Recorded money on a bill',
        'billing.earlier_day' => 'Entered for an earlier day',
        'bill.payment_mode' => 'Changed how a bill was paid',
        'ipd.payment_mode' => 'Changed how an IPD payment was taken',
        'ipd.reopened' => 'Reopened a closed IPD case',
        'ipd.bed_charging' => 'Changed automatic bed charges',
        'ipd.summary_ready' => 'Sent a discharge summary for approval',
        'ipd.admitted' => 'Admitted a patient',
        'ipd.updated' => 'Changed an IPD case',
        'ipd.bed_swapped' => 'Swapped two patients’ beds',
        'ipd.mlc' => 'Marked or changed MLC',
        'ipd.papers_signed' => 'Marked admission papers signed and filed',
        'ipd.papers_unsigned' => 'Took back the signed-and-filed mark',
        'ipd.bed_deleted' => 'Deleted a bed',
        'ipd.advice_closed' => 'Marked an advised admission as not coming',
        'ipd.discharge_time' => 'Corrected a discharge time',
        'ipd.telephone_order' => 'Wrote an inpatient order by telephone',
        'ipd.order_confirmed' => 'Confirmed a telephone order',
        'ipd.dose_removed' => 'Removed a medicine entry',
        'ipd.round_removed' => 'Removed a round from the chart',
        'ipd.vitals_removed' => 'Removed an observations entry',
        'ipd.fluid_removed' => 'Removed an intake / output entry',
        'ipd.infusion_end_removed' => 'Took back an infusion’s end',
        'ipd.rate_removed' => 'Removed an infusion rate change',
        'ipd.score_removed' => 'Removed a fall-risk score',
        'ipd.note_added' => 'Added a nursing note',
        'ipd.note_deleted' => 'Deleted an IPD note',
        'ipd.note_fall_changed' => 'Changed the fall a nursing note records',
        'ipd.handover_untaken' => 'Took back a Taken pressed by mistake',
        'setup.medicine_times' => 'Changed the medicine chart times',
        'setup.nursing_times' => 'Changed the nursing times',
        'setup.consent_wording' => 'Changed the consent wording',
        'bill.discount' => 'Changed a bill’s discount',
        'bill.made_visit' => 'Made a bill’s consultation into a visit',
        'expense.added' => 'Entered an expense',
        'expense.changed' => 'Changed an expense',
        'expense.cancelled' => 'Cancelled an expense',
        'staff.permissions' => 'Changed a person’s role or permissions',
        'lab.ordered' => 'Made a lab order',
        'lab.approved' => 'Approved a lab result',
        'lab.unapproved' => 'Withdrew approval of a lab result',
        'lab.template' => 'Saved a version of a lab report template',
        'day.closed' => 'Closed the day',
        'day.reopened' => 'Reopened a closed day',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['created_at' => 'datetime:Y-m-d H:i:s'];
    }

    /**
     * Notes one event. "Opened" events by the same person on the same record are noted once
     * every ten minutes, so moving back and forth does not flood the log. A failure to write
     * the log never stops the work it describes.
     */
    public static function record(string $action, ?int $patientId = null, ?Model $subject = null, ?string $summary = null, ?User $actor = null, ?string $actorName = null): void
    {
        try {
            // Normally the signed-in person. At sign-in itself there is nobody signed in yet, so the caller says who.
            $user = $actor ?? request()->user();
            if (! $user instanceof User && $actorName === null) {
                return;
            }
            // A patient acting from the app is not a staff member: the line carries their name only.
            $user = $user instanceof User ? $user : null;
            self::$written = true;
            $subjectType = $subject ? class_basename($subject) : null;

            if ($user && str_ends_with($action, '.opened') && self::where('user_id', $user->id)->where('action', $action)->where('patient_id', $patientId)
                ->where('subject_type', $subjectType)->where('subject_id', $subject?->getKey())->where('created_at', '>=', now()->subMinutes(10))->exists()) {
                return;
            }

            self::create([
                'user_id' => $user?->id, 'user_name' => $user?->name ?? $actorName, 'action' => $action, 'patient_id' => $patientId,
                'subject_type' => $subjectType, 'subject_id' => $subject?->getKey(),
                'summary' => $summary ? mb_substr($summary, 0, 1000) : null, 'ip' => request()->ip(), 'created_at' => now(),
            ]);
        } catch (Throwable $e) {
            report($e);
        }
    }

    /**
     * How a line reads on screen: what was done, and the details. A change caught by the
     * catch-all carries its own wording, "What was done · details".
     *
     * @return array{action: string, details: string|null}
     */
    public static function words(self $row): array
    {
        if ($row->action !== 'change') {
            return ['action' => self::ACTIONS[$row->action] ?? $row->action, 'details' => $row->summary];
        }
        [$action, $details] = array_pad(explode(' · ', (string) $row->summary, 2), 2, null);

        return ['action' => $action, 'details' => $details];
    }

    /**
     * Names the fields that differ between two versions of a record, for a readable summary.
     *
     * @param  array<string, string>  $labels  field => what it is called on screen
     */
    public static function changed(array $labels, array $before, array $after): ?string
    {
        $names = [];
        foreach ($labels as $field => $label) {
            $old = $before[$field] ?? null;
            $new = $after[$field] ?? null;
            if ((is_scalar($old) || $old === null ? (string) $old : json_encode($old)) !== (is_scalar($new) || $new === null ? (string) $new : json_encode($new))) {
                $names[] = $label;
            }
        }

        return $names ? 'Changed: '.implode(', ', $names) : null;
    }
}
