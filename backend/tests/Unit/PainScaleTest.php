<?php

namespace Tests\Unit;

use App\Support\PainScale;
use Carbon\CarbonImmutable;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

/**
 * The booklet's pain scales as the server keeps them: FLACC offered until the 6th birthday and the 0-10 scale from it,
 * no scale with no birth date, and the FLACC total worked out from the five items, never taken from the page. No
 * database; made-up birth dates.
 */
class PainScaleTest extends TestCase
{
    private function at(string $time): CarbonImmutable
    {
        return CarbonImmutable::parse($time);
    }

    public function test_flacc_until_the_sixth_birthday_the_numeric_scale_from_it_and_none_with_no_birth_date(): void
    {
        $born = $this->at('2020-11-30');
        $this->assertSame('flacc', PainScale::forAge($born, $this->at('2021-01-15 10:00')));
        $this->assertSame('flacc', PainScale::forAge($born, $this->at('2026-11-29 23:59')));
        // The 6th birthday, from its first minute.
        $this->assertSame('nrs', PainScale::forAge($born, $this->at('2026-11-30 00:00')));
        $this->assertSame('nrs', PainScale::forAge($born, $this->at('2026-11-30 10:00')));
        $this->assertSame('nrs', PainScale::forAge($this->at('1958-04-02'), $this->at('2026-11-30 10:00')));
        $this->assertNull(PainScale::forAge(null, $this->at('2026-11-30 10:00')));
        // Born on the 29th of February: the birthday in a year without one is the 28th, not the 1st of March.
        $this->assertSame('nrs', PainScale::forAge($this->at('2020-02-29'), $this->at('2026-02-28 09:00')));
        $this->assertSame('flacc', PainScale::forAge($this->at('2020-02-29'), $this->at('2026-02-27 23:00')));
    }

    public function test_the_flacc_total_is_the_sum_of_its_five_items(): void
    {
        $this->assertSame(0, PainScale::flaccTotal(['face' => 0, 'legs' => 0, 'activity' => 0, 'cry' => 0, 'consolability' => 0]));
        $this->assertSame(7, PainScale::flaccTotal(['face' => 2, 'legs' => 1, 'activity' => 2, 'cry' => 1, 'consolability' => 1]));
        $this->assertSame(10, PainScale::flaccTotal(['face' => 2, 'legs' => 2, 'activity' => 2, 'cry' => 2, 'consolability' => 2]));
        // As a form sends them, or as the database gives them back.
        $this->assertSame(3, PainScale::flaccTotal(['face' => '1', 'legs' => '1', 'activity' => '1', 'cry' => '0', 'consolability' => '0']));
        $this->assertSame(['face' => 1, 'legs' => 0, 'activity' => 2, 'cry' => 0, 'consolability' => 1], PainScale::flaccDetail(['consolability' => 1, 'activity' => '2', 'face' => 1, 'legs' => 0, 'cry' => 0]));
    }

    public function test_an_item_missing_or_out_of_its_range_is_refused_under_its_own_name(): void
    {
        try {
            PainScale::flaccTotal(['face' => 2, 'legs' => 3, 'activity' => -1, 'cry' => 1], 'round.');
            $this->fail('A FLACC with a wrong and a missing item was taken.');
        } catch (ValidationException $e) {
            $this->assertSame(['round.pain_detail.legs', 'round.pain_detail.activity', 'round.pain_detail.consolability'], array_keys($e->errors()));
            $this->assertSame('Choose 0, 1 or 2 for Consolability.', $e->errors()['round.pain_detail.consolability'][0]);
        }
    }
}
