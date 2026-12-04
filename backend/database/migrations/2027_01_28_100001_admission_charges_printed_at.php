<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('admission_charges', function (Blueprint $table) {
            // When this charge was first given to the patient on paper, as on the front desk's bills: an inpatient is
            // given a bill, more is added, and the next paper can be of only what was added since (the owner, 2026-12-04).
            $table->timestamp('printed_at')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('admission_charges', fn (Blueprint $table) => $table->dropColumn('printed_at'));
    }
};
