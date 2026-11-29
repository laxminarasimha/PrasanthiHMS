<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The medicine chart on the ward. An order may carry the times the doctor ticked, whether it is given as needed or as
 * a STAT, the last day of a course, whether the dose is decided at each time (insulin and the like), and, for an
 * order taken by telephone, the doctor who gave it and who confirmed it. A dose may say which time on the chart it was
 * given for, and the amount given when that is decided at each time. Structure only: every column is empty for the
 * orders and doses written before, and empty always means "from before the medicine chart", never "no".
 */
return new class extends Migration
{
    public function up(): void
    {
        // Each column on its own, so a run that stops halfway finishes on a re-run.
        $add = function (string $table, string $column, Closure $define): void {
            if (! Schema::hasColumn($table, $column)) {
                Schema::table($table, $define);
            }
        };

        // The chart times the doctor ticked ("HH:mm"). Empty: an older order, whose times are read from its word.
        $add('admission_orders', 'slots', fn (Blueprint $t) => $t->json('slots')->nullable());
        $add('admission_orders', 'prn', fn (Blueprint $t) => $t->boolean('prn')->nullable());
        $add('admission_orders', 'stat', fn (Blueprint $t) => $t->boolean('stat')->nullable());
        $add('admission_orders', 'planned_stop_on', fn (Blueprint $t) => $t->date('planned_stop_on')->nullable());
        $add('admission_orders', 'dose_each_time', fn (Blueprint $t) => $t->boolean('dose_each_time')->nullable());
        // A telephone order: the doctor who gave it. Who typed it stays in ordered_by.
        $add('admission_orders', 'telephone_doctor_id', fn (Blueprint $t) => $t->unsignedBigInteger('telephone_doctor_id')->nullable()->index());
        $add('admission_orders', 'confirmed_at', fn (Blueprint $t) => $t->dateTime('confirmed_at')->nullable());
        $add('admission_orders', 'confirmed_by', fn (Blueprint $t) => $t->unsignedBigInteger('confirmed_by')->nullable());
        // "HH:mm", PRN or STAT, and the chart day of that time. Empty: an older dose, filed when the chart is read.
        $add('admission_doses', 'slot', fn (Blueprint $t) => $t->string('slot', 5)->nullable());
        $add('admission_doses', 'slot_on', fn (Blueprint $t) => $t->date('slot_on')->nullable());
        $add('admission_doses', 'dose_given', fn (Blueprint $t) => $t->string('dose_given', 30)->nullable());
    }

    public function down(): void
    {
        $drop = function (string $table, string $column): void {
            if (Schema::hasColumn($table, $column)) {
                Schema::table($table, fn (Blueprint $t) => $t->dropColumn($column));
            }
        };

        foreach (['dose_given', 'slot_on', 'slot'] as $column) {
            $drop('admission_doses', $column);
        }
        foreach (['confirmed_by', 'confirmed_at'] as $column) {
            $drop('admission_orders', $column);
        }
        if (Schema::hasColumn('admission_orders', 'telephone_doctor_id')) {
            Schema::table('admission_orders', function (Blueprint $t) {
                $t->dropIndex(['telephone_doctor_id']);
                $t->dropColumn('telephone_doctor_id');
            });
        }
        foreach (['dose_each_time', 'planned_stop_on', 'stat', 'prn', 'slots'] as $column) {
            $drop('admission_orders', $column);
        }
    }
};
