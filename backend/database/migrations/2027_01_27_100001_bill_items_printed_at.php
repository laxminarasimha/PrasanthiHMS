<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('bill_items', function (Blueprint $table) {
            // When this line was first given to the patient on paper. The front desk prints the morning's bill, adds
            // tests in the evening, and wants a paper of only what was added since (the owner, 2026-12-04).
            $table->timestamp('printed_at')->nullable()->after('tax');
        });
    }

    public function down(): void
    {
        Schema::table('bill_items', fn (Blueprint $table) => $table->dropColumn('printed_at'));
    }
};
