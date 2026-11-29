<?php

namespace Tests\Feature;

use App\Enums\Role;
use App\Models\Admission;
use App\Models\AdmissionOrder;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The bedside chart's own permission: given with the Admin, Doctor and Nurse roles, still reached through the visit
 * pad unless it is unticked by name, given on top of a role only by an admin, and shown on the Staff page as it
 * really works. Made-up staff and patients throughout.
 */
class ChartPermissionTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    private string $chart;

    private Admission $case;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 10:00');
        $this->admin = User::factory()->create(['role' => 'admin']);
        $doctor = User::factory()->create(['role' => 'doctor']);
        $this->case = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '1', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $this->chart = "/api/ipd/admissions/{$this->case->id}/chart";
    }

    private function vitals(User $as): int
    {
        Sanctum::actingAs($as);

        return $this->postJson("{$this->chart}/vitals", ['recorded_at' => now()->format('Y-m-d H:i'), 'pulse' => 82])->status();
    }

    /**
     * Saves a person's permissions as the Staff page does, every tick of the hospital system sent as it shows them; or,
     * with $only, just the ticks named, as the permissions were saved before the chart had its own.
     */
    private function save(User $person, array $ticks, ?User $as = null, bool $only = false): TestResponse
    {
        Sanctum::actingAs($as ?? $this->admin);
        $all = $only ? $ticks : collect($person->abilities)->reject(fn (bool $allowed, string $key) => str_starts_with($key, 'wf:'))->merge($ticks)->all();

        return $this->putJson("/api/staff/{$person->id}", ['name' => $person->name, 'email' => $person->email, 'role' => $person->role->value, 'gender' => 'female', 'phone' => $person->phone, 'permissions' => $all, 'reason' => 'Sample reason']);
    }

    /**
     * Gives a person another role as the Staff page does: that role's own ticks, less those the one saving cannot give,
     * neither holding them nor the person having them already.
     */
    private function changeRole(User $person, string $role, User $as): TestResponse
    {
        $preset = Role::from($role);
        $ticks = collect($person->abilities)->reject(fn (bool $allowed, string $key) => str_starts_with($key, 'wf:'))
            ->map(fn (bool $allowed, string $key) => User::roleAllows($preset, $key) && ($allowed || ($as->abilities[$key] ?? false)))->all();
        Sanctum::actingAs($as);

        return $this->putJson("/api/staff/{$person->id}", ['name' => $person->name, 'email' => $person->email, 'role' => $role, 'gender' => 'female', 'phone' => $person->phone, 'permissions' => $ticks, 'reason' => 'Sample reason']);
    }

    public function test_the_roles_that_chart_and_what_me_says(): void
    {
        foreach (['admin' => true, 'doctor' => true, 'nurse' => true, 'manager' => false, 'frontdesk' => false, 'lab_tech' => false, 'pharmacist' => false, 'hr' => false] as $role => $charts) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson('/api/me')->assertOk()->assertJsonPath('can_chart_ipd', $charts)->assertJsonPath('abilities.canChartIpd', $charts);
        }
        $this->assertContains('canChartIpd', User::SENSITIVE);
        Sanctum::actingAs($this->admin);
        $entry = collect($this->getJson('/api/staff/catalogue')->assertOk()->json('abilities'))->firstWhere('key', 'canChartIpd');
        $this->assertSame(['IPD bedside chart', true, ['admin', 'doctor', 'nurse']], [$entry['label'], $entry['sensitive'], $entry['roles']]);

        // On the ward: those who chart and do not approve IPD work.
        $this->assertSame([true, false, false], [User::factory()->create(['role' => 'nurse'])->onWard(), User::factory()->create(['role' => 'doctor'])->onWard(), $this->admin->onWard()]);
    }

    public function test_the_visit_pad_still_charts_until_the_chart_is_taken_away_by_name(): void
    {
        // A nurse without the visit pad still charts, through her role.
        $nurse = User::factory()->create(['role' => 'nurse', 'permissions' => ['canConsult' => false]]);
        $this->assertSame(201, $this->vitals($nurse));
        $this->getJson('/api/doctor/abnormal-results')->assertForbidden();

        // A manager given the visit pad (as before the chart had its own tick) charts, and the Staff page shows the chart ticked.
        $manager = User::factory()->create(['role' => 'manager']);
        $this->assertSame(403, $this->vitals($manager));
        $this->save($manager, ['canConsult' => true], null, true)->assertOk()->assertJsonPath('abilities.canChartIpd', true);
        $this->assertSame(201, $this->vitals($manager->fresh()));
        // Given the visit pad on the Staff page with the chart left unticked, he does not chart: the page shows what is kept.
        $another = User::factory()->create(['role' => 'manager']);
        $this->save($another, ['canConsult' => true])->assertOk()->assertJsonPath('abilities.canConsult', true)->assertJsonPath('abilities.canChartIpd', false);
        $this->assertSame(403, $this->vitals($another->fresh()));
        // Unticked on the Staff page: kept, though the role does not give it, and the chart is closed to him.
        $this->save($manager->fresh(), ['canChartIpd' => false])->assertOk()->assertJsonPath('abilities.canChartIpd', false)->assertJsonPath('abilities.canConsult', true);
        $this->assertFalse($manager->fresh()->permissions['canChartIpd']);
        $this->assertSame(403, $this->vitals($manager->fresh()));
        Sanctum::actingAs($manager->fresh());
        $this->getJson('/api/me')->assertJsonPath('can_chart_ipd', false)->assertJsonPath('can_consult', true);

        // A nurse with the chart unticked does not chart, visit pad or not.
        $unticked = User::factory()->create(['role' => 'nurse']);
        $this->save($unticked, ['canChartIpd' => false])->assertOk();
        $this->assertSame(403, $this->vitals($unticked->fresh()));
        // Nobody else gets an unticked chart stored: a front desk login saved as it is keeps no such mark.
        $desk = User::factory()->create(['role' => 'frontdesk']);
        $this->save($desk, [])->assertOk();
        $this->assertNull($desk->fresh()->permissions);
    }

    public function test_only_an_admin_gives_the_chart_on_top_of_a_role(): void
    {
        $desk = User::factory()->create(['role' => 'frontdesk', 'name' => 'Sample Desk']);
        $doctor = User::factory()->create(['role' => 'doctor']);

        $this->save($desk, ['canChartIpd' => true], $doctor)->assertStatus(422)->assertJsonPath('errors.permissions.0', 'Only an admin can give these on top of the role: IPD bedside chart.');
        $this->save($desk, ['canChartIpd' => true])->assertOk()->assertJsonPath('abilities.canChartIpd', true);
        Sanctum::actingAs($this->admin);
        $this->assertStringContainsString('Given: IPD bedside chart', $this->getJson("/api/staff/{$desk->id}/permission-history")->assertOk()->json('0.what'));
        // Given the chart (and the IPD screens), the desk login charts and is on the ward.
        $this->assertSame(201, $this->vitals($desk->fresh()));
        $this->assertTrue($desk->fresh()->onWard());

        // A doctor still makes a nurse's login, which carries the chart through its role.
        Sanctum::actingAs($doctor);
        $this->postJson('/api/staff', ['name' => 'Sample New Nurse', 'email' => 'new-nurse@example.test', 'password' => 'a-long-password-1', 'role' => 'nurse', 'gender' => 'female', 'phone' => '9000000011'])
            ->assertCreated()->assertJsonPath('abilities.canChartIpd', true);
    }

    public function test_a_manager_who_charts_through_the_visit_pad_gives_the_chart_with_a_role_that_carries_it(): void
    {
        // Given the visit pad before the chart had its own tick: he charts, and his own Staff page shows the chart ticked.
        $manager = User::factory()->create(['role' => 'manager']);
        $this->save($manager, ['canConsult' => true], null, true)->assertOk();
        $manager = $manager->fresh();
        $this->assertSame([true, false], [$manager->abilities['canChartIpd'], $manager->allows('canChartIpd')]);

        // He makes a front desk login a nurse's, with the ticks the page offers him: the nurse charts.
        $desk = User::factory()->create(['role' => 'frontdesk']);
        $this->changeRole($desk, 'nurse', $manager)->assertOk()->assertJsonPath('abilities.canChartIpd', true);
        $this->assertSame(201, $this->vitals($desk->fresh()));
        // He gives the chart back to a nurse it was taken from.
        $nurse = User::factory()->create(['role' => 'nurse', 'permissions' => ['canChartIpd' => false]]);
        $this->save($nurse, ['canChartIpd' => true], $manager)->assertOk()->assertJsonPath('abilities.canChartIpd', true);
        $this->assertSame(201, $this->vitals($nurse->fresh()));
        // On top of a role that does not carry it, the chart is still the admin's alone to give.
        $other = User::factory()->create(['role' => 'frontdesk']);
        $this->save($other, ['canChartIpd' => true], $manager)->assertStatus(422)->assertJsonPath('errors.permissions.0', 'Only an admin can give these on top of the role: IPD bedside chart.');
    }

    public function test_an_own_record_login_reaches_none_of_the_chart(): void
    {
        $ward = User::factory()->create(['role' => 'staff', 'email' => null, 'phone' => '9000000021', 'password' => Hash::make('482915'), 'sign_in_with' => 'pin', 'permissions' => ['canChartIpd' => true]]);
        Sanctum::actingAs($ward);

        $this->getJson($this->chart)->assertForbidden();
        $this->postJson("{$this->chart}/vitals", ['recorded_at' => now()->format('Y-m-d H:i'), 'pulse' => 82])->assertForbidden();
        $this->getJson("{$this->chart}/mar")->assertForbidden();
        $this->getJson('/api/ipd/ward')->assertForbidden();
    }

    public function test_the_summary_offers_the_chart_to_whoever_charts(): void
    {
        AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample Ceftriaxone', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'BD', 'started_at' => '2026-11-28 09:00']);
        // A nurse whose visit pad was taken away still charts, so the stay's medicines are offered to her.
        Sanctum::actingAs(User::factory()->create(['role' => 'nurse', 'permissions' => ['canConsult' => false]]));
        $offers = $this->getJson("/api/ipd/admissions/{$this->case->id}/summary/from-stay")->assertOk()->json();
        $this->assertStringContainsString('Inj Sample Ceftriaxone', json_encode($offers));
    }
}
