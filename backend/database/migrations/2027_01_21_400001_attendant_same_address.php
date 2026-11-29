<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Whether the attendant of a stay lives at the patient's address, as the desk answered it: yes, no, or empty when
 * nobody has been asked. Structure only: every stay entered before this keeps it empty, so its attendant's address is
 * asked for, never taken to be the patient's.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('admissions', 'attendant_same_address')) {
            Schema::table('admissions', fn (Blueprint $table) => $table->boolean('attendant_same_address')->nullable()->after('attendant_address'));
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('admissions', 'attendant_same_address')) {
            Schema::table('admissions', fn (Blueprint $table) => $table->dropColumn('attendant_same_address'));
        }
    }
};
