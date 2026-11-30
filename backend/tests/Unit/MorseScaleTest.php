<?php

namespace Tests\Unit;

use App\Models\AdmissionScore;
use Illuminate\Validation\ValidationException;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * The Morse fall-risk scale as the booklet prints it, scored on the server: six items, each answered, the points of
 * each kept with it, the total and its band. No database is used.
 */
class MorseScaleTest extends TestCase
{
    /** Every item answered with its lowest answer. */
    private const NONE = ['falls' => 'no', 'secondary' => 'no', 'aid' => 'none', 'iv' => 'no', 'gait' => 'normal', 'mental' => 'oriented'];

    public function test_the_scale_is_the_booklets_six_items_with_their_points_and_bands(): void
    {
        $this->assertSame(['falls', 'secondary', 'aid', 'iv', 'gait', 'mental'], array_keys(AdmissionScore::MORSE));
        $this->assertSame(['History of Falls', 'Secondary Diagnosis', 'Ambulatory Aid', 'IV / Heparin Lock', 'Gait / Transferring', 'Mental Status'], array_column(AdmissionScore::MORSE, 'label'));
        $points = array_map(fn (array $item) => array_map(fn (array $answer) => $answer[1], $item['answers']), AdmissionScore::MORSE);
        $this->assertSame([
            'falls' => ['yes' => 25, 'no' => 0],
            'secondary' => ['yes' => 15, 'no' => 0],
            'aid' => ['furniture' => 30, 'crutches' => 15, 'none' => 0],
            'iv' => ['yes' => 20, 'no' => 0],
            'gait' => ['impaired' => 20, 'weak' => 10, 'normal' => 0],
            'mental' => ['forgets' => 15, 'oriented' => 0],
        ], $points);
        $this->assertSame('Crutches/Cane/Walker', AdmissionScore::MORSE['aid']['answers']['crutches'][0]);
        $this->assertSame('None / Bedrest / Wheel Chair', AdmissionScore::MORSE['aid']['answers']['none'][0]);
        $this->assertSame([['low', 0, 24, 'Low Risk'], ['moderate', 25, 44, 'Moderate Risk'], ['high', 45, null, 'High Risk']], array_map(fn (array $b) => [$b['key'], $b['from'], $b['to'], $b['label']], AdmissionScore::BANDS));
    }

    public function test_a_score_keeps_each_answer_with_its_points_in_the_scales_order(): void
    {
        $score = AdmissionScore::morse(['mental' => 'forgets', 'gait' => 'weak', 'iv' => 'yes', 'aid' => 'crutches', 'secondary' => 'no', 'falls' => 'yes']);

        $this->assertSame([
            ['key' => 'falls', 'answer' => 'yes', 'points' => 25],
            ['key' => 'secondary', 'answer' => 'no', 'points' => 0],
            ['key' => 'aid', 'answer' => 'crutches', 'points' => 15],
            ['key' => 'iv', 'answer' => 'yes', 'points' => 20],
            ['key' => 'gait', 'answer' => 'weak', 'points' => 10],
            ['key' => 'mental', 'answer' => 'forgets', 'points' => 15],
        ], $score['items']);
        $this->assertSame([85, 'high'], [$score['total'], $score['band']]);
    }

    /** @return array<string, array{0: array<string, string>, 1: int, 2: string}> */
    public static function totals(): array
    {
        return [
            'nothing' => [[], 0, 'low'],
            'an IV only: 20' => [['iv' => 'yes'], 20, 'low'],
            'a fall only: 25, the first moderate' => [['falls' => 'yes'], 25, 'moderate'],
            'a diagnosis and a weak gait: 25' => [['secondary' => 'yes', 'gait' => 'weak'], 25, 'moderate'],
            'furniture and a weak gait: 40' => [['aid' => 'furniture', 'gait' => 'weak'], 40, 'moderate'],
            'a fall and an IV: 45, the first high' => [['falls' => 'yes', 'iv' => 'yes'], 45, 'high'],
            'every highest answer: 125' => [['falls' => 'yes', 'secondary' => 'yes', 'aid' => 'furniture', 'iv' => 'yes', 'gait' => 'impaired', 'mental' => 'forgets'], 125, 'high'],
        ];
    }

    /** @param array<string, string> $answers */
    #[DataProvider('totals')]
    public function test_the_total_and_its_band(array $answers, int $total, string $band): void
    {
        $score = AdmissionScore::morse($answers + self::NONE);

        $this->assertSame([$total, $band], [$score['total'], $score['band']]);
    }

    public function test_the_bands_change_at_25_and_at_45(): void
    {
        $this->assertSame(
            ['low', 'low', 'moderate', 'moderate', 'high', 'high'],
            array_map(fn (int $total) => AdmissionScore::bandOf($total), [0, 24, 25, 44, 45, 125]),
        );
    }

    public function test_nothing_is_taken_as_an_answer_that_was_not_given(): void
    {
        // Every item left out is named, each under its own key; none is taken as "no".
        $refused = $this->refusal([]);
        $this->assertSame(['answers.falls', 'answers.secondary', 'answers.aid', 'answers.iv', 'answers.gait', 'answers.mental'], array_keys($refused));
        $this->assertSame('Answer History of Falls.', $refused['answers.falls'][0]);

        // One left out, one empty, one the item does not have.
        $refused = $this->refusal(['falls' => 'yes', 'secondary' => '', 'aid' => 'stick', 'iv' => 'no', 'gait' => 'normal']);
        $this->assertSame(['answers.secondary', 'answers.aid', 'answers.mental'], array_keys($refused));
        $this->assertSame('Choose one of the answers for Ambulatory Aid.', $refused['answers.aid'][0]);
        $this->assertSame('Answer Mental Status.', $refused['answers.mental'][0]);

        // An answer of another item, or the points themselves, are not answers.
        $this->assertSame(['answers.falls'], array_keys($this->refusal(['falls' => 'furniture'] + self::NONE)));
        $this->assertSame(['answers.gait'], array_keys($this->refusal(['gait' => 20] + self::NONE)));
    }

    public function test_what_is_not_one_of_the_six_items_is_not_read(): void
    {
        $this->assertSame([0, 'low'], array_values(array_intersect_key(AdmissionScore::morse(self::NONE + ['total' => 125, 'band' => 'high']), ['total' => 1, 'band' => 1])));
    }

    /**
     * @param  array<string, mixed>  $answers
     * @return array<string, list<string>>
     */
    private function refusal(array $answers): array
    {
        try {
            AdmissionScore::morse($answers);
        } catch (ValidationException $e) {
            return $e->errors();
        }
        $this->fail('The answers were taken.');
    }
}
