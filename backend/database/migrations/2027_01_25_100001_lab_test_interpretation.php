<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('lab_tests', function (Blueprint $table) {
            // A note on how to read the test's result (the cut-offs for a fasting sugar, an HbA1c, a TSH), printed small
            // under its results when the lab chooses to. The lab's own words, kept with the test; not part of a result.
            $table->text('interpretation')->nullable()->after('default_comment');
        });
    }

    public function down(): void
    {
        Schema::table('lab_tests', fn (Blueprint $table) => $table->dropColumn('interpretation'));
    }
};
