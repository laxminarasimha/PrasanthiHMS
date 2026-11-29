<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The admission pages of the booklet, on the stay: the attendant's relation and address, the department and the
 * referring doctor when they are not the usual ones, the medico-legal (MLC) mark with who changed it and why, and when
 * the admission pages were printed and signed and filed. A room for each bed, kept on the bed history as it was at the
 * time, like the ward and bed number. Structure only: older stays keep these empty, and an empty MLC mark means it was
 * never asked, not "no".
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

        $add('admissions', 'attendant_relation', fn (Blueprint $t) => $t->string('attendant_relation', 30)->nullable());
        // Empty: the attendant lives at the patient's address.
        $add('admissions', 'attendant_address', fn (Blueprint $t) => $t->string('attendant_address', 255)->nullable());
        // Empty: the doctor's own department.
        $add('admissions', 'department', fn (Blueprint $t) => $t->string('department', 255)->nullable());
        $add('admissions', 'referred_by', fn (Blueprint $t) => $t->string('referred_by', 255)->nullable());
        $add('admissions', 'referral_doctor_id', fn (Blueprint $t) => $t->unsignedBigInteger('referral_doctor_id')->nullable()->index());
        // Empty: not answered.
        $add('admissions', 'is_mlc', fn (Blueprint $t) => $t->boolean('is_mlc')->nullable());
        $add('admissions', 'mlc_changed_at', fn (Blueprint $t) => $t->dateTime('mlc_changed_at')->nullable());
        $add('admissions', 'mlc_changed_by', fn (Blueprint $t) => $t->unsignedBigInteger('mlc_changed_by')->nullable());
        $add('admissions', 'mlc_change_reason', fn (Blueprint $t) => $t->string('mlc_change_reason', 255)->nullable());
        $add('admissions', 'papers_printed_at', fn (Blueprint $t) => $t->dateTime('papers_printed_at')->nullable());
        $add('admissions', 'papers_printed_by', fn (Blueprint $t) => $t->unsignedBigInteger('papers_printed_by')->nullable());
        $add('admissions', 'papers_signed_at', fn (Blueprint $t) => $t->dateTime('papers_signed_at')->nullable());
        $add('admissions', 'papers_signed_by', fn (Blueprint $t) => $t->unsignedBigInteger('papers_signed_by')->nullable());
        // What each part of the pages looked like when they were signed, to tell what has changed since.
        $add('admissions', 'papers_signed_hashes', fn (Blueprint $t) => $t->json('papers_signed_hashes')->nullable());
        $add('beds', 'room', fn (Blueprint $t) => $t->string('room', 30)->nullable()->after('bed_no'));
        $add('admission_beds', 'room', fn (Blueprint $t) => $t->string('room', 30)->nullable()->after('bed_no'));
    }

    public function down(): void
    {
        $drop = function (string $table, string $column): void {
            if (Schema::hasColumn($table, $column)) {
                Schema::table($table, fn (Blueprint $t) => $t->dropColumn($column));
            }
        };

        $drop('admission_beds', 'room');
        $drop('beds', 'room');
        foreach (['papers_signed_hashes', 'papers_signed_by', 'papers_signed_at', 'papers_printed_by', 'papers_printed_at', 'mlc_change_reason', 'mlc_changed_by', 'mlc_changed_at', 'is_mlc'] as $column) {
            $drop('admissions', $column);
        }
        if (Schema::hasColumn('admissions', 'referral_doctor_id')) {
            Schema::table('admissions', function (Blueprint $t) {
                $t->dropIndex(['referral_doctor_id']);
                $t->dropColumn('referral_doctor_id');
            });
        }
        foreach (['referred_by', 'department', 'attendant_address', 'attendant_relation'] as $column) {
            $drop('admissions', $column);
        }
    }
};
