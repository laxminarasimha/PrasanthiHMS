<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            // A doctor's own lists for the visit pad: complaints of their own with how each history is taken, and
            // what they usually give for a diagnosis (tests, medicines, advice).
            $table->json('pad_lists')->nullable()->after('rx_settings');
        });
    }

    public function down(): void
    {
        Schema::table('users', fn (Blueprint $table) => $table->dropColumn('pad_lists'));
    }
};
