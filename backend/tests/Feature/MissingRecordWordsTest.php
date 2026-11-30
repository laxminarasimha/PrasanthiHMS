<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * A record named in the address that is no longer there, most often removed on another screen a moment before (a
 * bottle removed while another nurse records it Finished): the answer says so in plain words, never the framework's
 * "No query results for model [App\Models\…]". An address that names no route at all is still a plain 404.
 */
class MissingRecordWordsTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_record_no_longer_there_is_said_in_plain_words(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));

        $answer = $this->getJson('/api/patients/987654')->assertNotFound();
        $this->assertSame('This is no longer there: it may have been removed on another screen. Read the page again to see it as it is now.', $answer->json('message'));
        $this->assertStringNotContainsString('No query results', (string) $answer->getContent());

        $this->getJson('/api/no-such-address')->assertNotFound();
    }
}
