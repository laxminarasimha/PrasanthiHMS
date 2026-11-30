<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The nursing chart, notes and handover (stage 3 of the case sheet). A round of observations may carry a pain scale
 * and its FLACC items, urine sugar and ketones, and a sugar meter's HI or LO; intake and output may say which round
 * they were written with, and an intake which finished bottle it came from. An order may be given as an infusion (IV
 * fluid, or a medicine run in) and be marked insulin. A dose that is a bottle may carry its rate, when it finished and
 * who recorded that, the volume that went in, and, for insulin, the sugar reading it was decided on; a bottle's rate
 * changes are entries of their own. A nursing note may be marked as a handover and taken by the next nurse, may record
 * a fall and when that was put on record, and may say which round it charted. A case keeps when it was last reopened,
 * and which condition of the health summary is the diabetes. A fall-risk score (Morse) is a record of its own.
 *
 * Structure only: every new column is empty for what was written before, and empty always means "from before the
 * nursing chart", never "no" or "nil". People are named by id with no foreign key on the old tables, as before.
 */
return new class extends Migration
{
    public function up(): void
    {
        // Each column, and each index, on its own, so a run that stops halfway finishes on a re-run.
        $add = function (string $table, string $column, Closure $define): void {
            if (! Schema::hasColumn($table, $column)) {
                Schema::table($table, $define);
            }
        };
        $index = function (string $table, array $columns, bool $unique = false): void {
            if (Schema::hasIndex($table, $columns, $unique ? 'unique' : null)) {
                return;
            }
            Schema::table($table, fn (Blueprint $t) => $unique ? $t->unique($columns) : $t->index($columns));
        };

        // A round's pain scale (nrs, flacc) and the five FLACC items as scored; urine checked with a strip, as the
        // strip reads (Nil, Trace, +, ++ ...); a meter's HI or LO, with the number then left empty.
        $add('admission_vitals', 'pain_scale', fn (Blueprint $t) => $t->string('pain_scale', 10)->nullable());
        $add('admission_vitals', 'pain_detail', fn (Blueprint $t) => $t->json('pain_detail')->nullable());
        $add('admission_vitals', 'urine_sugar', fn (Blueprint $t) => $t->string('urine_sugar', 20)->nullable());
        $add('admission_vitals', 'urine_ketones', fn (Blueprint $t) => $t->string('urine_ketones', 20)->nullable());
        $add('admission_vitals', 'blood_sugar_mark', fn (Blueprint $t) => $t->string('blood_sugar_mark', 2)->nullable());

        // The round an entry was written with, and the finished bottle an intake came from: one intake per bottle.
        $add('admission_fluids', 'admission_vital_id', fn (Blueprint $t) => $t->unsignedBigInteger('admission_vital_id')->nullable());
        $index('admission_fluids', ['admission_vital_id']);
        $add('admission_fluids', 'admission_dose_id', fn (Blueprint $t) => $t->unsignedBigInteger('admission_dose_id')->nullable());
        $index('admission_fluids', ['admission_dose_id'], true);

        // Given as an infusion: fluid (a bottle of IV fluid) or drug (a medicine run in). Insulin, as the doctor marked it.
        $add('admission_orders', 'infusion', fn (Blueprint $t) => $t->string('infusion', 10)->nullable());
        $add('admission_orders', 'insulin', fn (Blueprint $t) => $t->boolean('insulin')->nullable());

        // A bottle: the rate it was started at, when it ended and who recorded that, when that was entered (the
        // server's clock), the volume that went in; an insulin dose: the sugar reading it was decided on.
        $add('admission_doses', 'rate', fn (Blueprint $t) => $t->string('rate', 30)->nullable());
        $add('admission_doses', 'ended_at', fn (Blueprint $t) => $t->dateTime('ended_at')->nullable());
        $add('admission_doses', 'ended_by', fn (Blueprint $t) => $t->unsignedBigInteger('ended_by')->nullable());
        $add('admission_doses', 'ended_entered_at', fn (Blueprint $t) => $t->dateTime('ended_entered_at')->nullable());
        $add('admission_doses', 'volume_ml', fn (Blueprint $t) => $t->unsignedInteger('volume_ml')->nullable());
        $add('admission_doses', 'admission_vital_id', fn (Blueprint $t) => $t->unsignedBigInteger('admission_vital_id')->nullable());
        $index('admission_doses', ['admission_vital_id']);

        // A handover: which one it is for (the 8 PM handover, or the minute a handover at another time was marked),
        // its kind (shift, other, move), when it was marked; who took it, when, and what the note said then. The
        // round a note charted, and a fall it records, with when the fall was put on record (the server's clock).
        $add('admission_notes', 'handover_for', fn (Blueprint $t) => $t->dateTime('handover_for')->nullable());
        $add('admission_notes', 'handover_kind', fn (Blueprint $t) => $t->string('handover_kind', 10)->nullable());
        $add('admission_notes', 'handover_at', fn (Blueprint $t) => $t->dateTime('handover_at')->nullable());
        $add('admission_notes', 'taken_by', fn (Blueprint $t) => $t->unsignedBigInteger('taken_by')->nullable());
        $index('admission_notes', ['taken_by']);
        $add('admission_notes', 'taken_at', fn (Blueprint $t) => $t->dateTime('taken_at')->nullable());
        $add('admission_notes', 'taken_mark', fn (Blueprint $t) => $t->string('taken_mark', 64)->nullable());
        $add('admission_notes', 'admission_vital_id', fn (Blueprint $t) => $t->unsignedBigInteger('admission_vital_id')->nullable());
        $index('admission_notes', ['admission_vital_id']);
        $add('admission_notes', 'fell_at', fn (Blueprint $t) => $t->dateTime('fell_at')->nullable());
        $add('admission_notes', 'fell_noted_at', fn (Blueprint $t) => $t->dateTime('fell_noted_at')->nullable());
        $index('admission_notes', ['admission_id', 'handover_for']);

        // When the case was last reopened (the server's clock), and the condition someone chose as the diabetes.
        $add('admissions', 'reopened_at', fn (Blueprint $t) => $t->dateTime('reopened_at')->nullable());
        $add('admissions', 'dm_item_id', fn (Blueprint $t) => $t->unsignedBigInteger('dm_item_id')->nullable());

        // A score of the stay, as it was scored: each answer with its points, the total and the band. Only Morse yet.
        if (! Schema::hasTable('admission_scores')) {
            Schema::create('admission_scores', function (Blueprint $table) {
                $table->id();
                $table->foreignId('admission_id')->constrained()->cascadeOnDelete();
                $table->string('scale', 20)->default('morse');
                $table->dateTime('scored_at');
                $table->json('items');
                $table->unsignedTinyInteger('total');
                $table->string('band', 10);
                // What made it due: admission, daily, moved, fall, operation, reopened, other. Never the audit's "reason".
                $table->string('occasion', 20)->nullable();
                $table->string('remarks')->nullable();
                $table->foreignId('scored_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();
                $table->index(['admission_id', 'scale', 'scored_at']);
            });
        }

        // A running bottle's rate as it was changed, in its own entries; the bottle's start keeps the first rate.
        if (! Schema::hasTable('admission_dose_rates')) {
            Schema::create('admission_dose_rates', function (Blueprint $table) {
                $table->id();
                $table->foreignId('admission_dose_id')->constrained()->cascadeOnDelete();
                $table->dateTime('changed_at');
                $table->string('rate', 30);
                $table->foreignId('changed_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();
                $table->index(['admission_dose_id', 'changed_at']);
            });
        }
    }

    public function down(): void
    {
        $drop = function (string $table, string $column): void {
            if (Schema::hasColumn($table, $column)) {
                Schema::table($table, fn (Blueprint $t) => $t->dropColumn($column));
            }
        };
        // An index goes before its columns.
        $dropIndex = function (string $table, array $columns, bool $unique = false): void {
            if (Schema::hasIndex($table, $columns, $unique ? 'unique' : null)) {
                Schema::table($table, fn (Blueprint $t) => $unique ? $t->dropUnique($columns) : $t->dropIndex($columns));
            }
        };

        Schema::dropIfExists('admission_dose_rates');
        Schema::dropIfExists('admission_scores');

        foreach (['dm_item_id', 'reopened_at'] as $column) {
            $drop('admissions', $column);
        }

        $dropIndex('admission_notes', ['admission_id', 'handover_for']);
        $dropIndex('admission_notes', ['admission_vital_id']);
        $dropIndex('admission_notes', ['taken_by']);
        foreach (['fell_noted_at', 'fell_at', 'admission_vital_id', 'taken_mark', 'taken_at', 'taken_by', 'handover_at', 'handover_kind', 'handover_for'] as $column) {
            $drop('admission_notes', $column);
        }

        $dropIndex('admission_doses', ['admission_vital_id']);
        foreach (['admission_vital_id', 'volume_ml', 'ended_entered_at', 'ended_by', 'ended_at', 'rate'] as $column) {
            $drop('admission_doses', $column);
        }

        foreach (['insulin', 'infusion'] as $column) {
            $drop('admission_orders', $column);
        }

        $dropIndex('admission_fluids', ['admission_dose_id'], true);
        $dropIndex('admission_fluids', ['admission_vital_id']);
        foreach (['admission_dose_id', 'admission_vital_id'] as $column) {
            $drop('admission_fluids', $column);
        }

        foreach (['blood_sugar_mark', 'urine_ketones', 'urine_sugar', 'pain_detail', 'pain_scale'] as $column) {
            $drop('admission_vitals', $column);
        }
    }
};
