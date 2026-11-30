<?php

namespace Tests\Unit;

use App\Models\AdmissionNote;
use Tests\TestCase;

/**
 * What a handover's Taken is checked against: a note's fingerprint, the same for the same note however it was saved or
 * read back (the live database keeps a note's boxes in an order of its own). Notes built in memory, no database.
 */
class NoteFingerprintTest extends TestCase
{
    private function note(array $more = []): AdmissionNote
    {
        return (new AdmissionNote)->forceFill($more + [
            'kind' => 'nursing', 'noted_at' => '2026-11-30 19:45', 'body' => 'Sample handover: settled, febrile at 6 PM.',
            'details' => ['bp' => '120/80', 'pulse' => '84', 'output' => ''],
        ]);
    }

    public function test_one_notes_boxes_in_two_orders_give_one_fingerprint(): void
    {
        $saved = $this->note();
        $readBack = $this->note(['details' => ['output' => null, 'pulse' => '84', 'bp' => '120/80']]);

        $this->assertSame($saved->fingerprint(), $readBack->fingerprint());
        $this->assertSame(64, strlen($saved->fingerprint()));
    }

    public function test_it_changes_with_what_the_note_says_and_not_with_how_it_is_written_down(): void
    {
        $note = $this->note();
        $mark = $note->fingerprint();

        // Space around the text, a box left empty, a time given with seconds: the same note.
        $this->assertSame($mark, $this->note(['body' => "  Sample handover: settled, febrile at 6 PM.\n", 'details' => ['pulse' => '84', 'bp' => '120/80']])->fingerprint());
        $this->assertSame($mark, $this->note(['noted_at' => '2026-11-30 19:45:30'])->fingerprint());
        // Not the round it charted, which is corrected on the chart; nor the marks themselves.
        $this->assertSame($mark, $this->note(['admission_vital_id' => 12, 'taken_by' => 9, 'taken_at' => '2026-11-30 20:05', 'handover_for' => '2026-11-30 20:00'])->fingerprint());

        // Its words, a box, its time, its kind, and the fall it records: another note.
        foreach ([
            ['body' => 'Sample handover: settled, febrile at 6 PM. 10 PM antibiotic due.'],
            ['details' => ['bp' => '124/80', 'pulse' => '84']],
            ['noted_at' => '2026-11-30 19:50'],
            ['kind' => 'clinical'],
            ['fell_at' => '2026-11-30 02:40'],
        ] as $change) {
            $this->assertNotSame($mark, $this->note($change)->fingerprint(), (string) json_encode($change));
        }
    }
}
