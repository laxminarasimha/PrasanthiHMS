<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The patient information record of the admission booklet: how the care-of person is related (S/o, W/o, D/o or C/o),
 * the mother's name, marital status, religion and nationality. All optional. A care-of name saved before this keeps a
 * NULL relation and reads as "C/o"; no relation is guessed for it.
 */
return new class extends Migration
{
    /** Each column with the one it follows. Each is added on its own, so a run that stops halfway finishes on a re-run. */
    private const COLUMNS = [
        'care_of_relation' => [10, 'care_of'],
        'mother_name' => [255, 'care_of_relation'],
        'marital_status' => [20, 'mother_name'],
        'religion' => [50, 'occupation'],
        'nationality' => [50, 'religion'],
    ];

    public function up(): void
    {
        foreach (self::COLUMNS as $column => [$length, $after]) {
            if (! Schema::hasColumn('patients', $column)) {
                Schema::table('patients', fn (Blueprint $table) => $table->string($column, $length)->nullable()->after($after));
            }
        }
    }

    public function down(): void
    {
        foreach (array_reverse(array_keys(self::COLUMNS)) as $column) {
            if (Schema::hasColumn('patients', $column)) {
                Schema::table('patients', fn (Blueprint $table) => $table->dropColumn($column));
            }
        }
    }
};
