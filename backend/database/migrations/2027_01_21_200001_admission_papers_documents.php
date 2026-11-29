<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The admission desk's papers (the declaration by patient or attendant, and the general consent) keep the answers and
 * the wording they were issued with, and the language they were issued in. Documents issued before this are English.
 * The wording itself lives in the settings, written from Setup; nothing is seeded here.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasColumn('patient_documents', 'details')) {
            Schema::table('patient_documents', fn (Blueprint $table) => $table->json('details')->nullable());
        }
        if (! Schema::hasColumn('patient_documents', 'language')) {
            Schema::table('patient_documents', fn (Blueprint $table) => $table->string('language', 2)->default('en'));
        }
    }

    public function down(): void
    {
        foreach (['language', 'details'] as $column) {
            if (Schema::hasColumn('patient_documents', $column)) {
                Schema::table('patient_documents', fn (Blueprint $table) => $table->dropColumn($column));
            }
        }
    }
};
