<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('lab_order_items', function (Blueprint $table) {
            // A test reported with a critical value: which readings and limits ("Serum Potassium 6.9 mmol/L, above 6.5"),
            // whom the lab told (in its own words), when, and who in the lab recorded it.
            $table->text('critical_note')->nullable()->after('remarks');
            $table->string('critical_informed', 150)->nullable()->after('critical_note');
            $table->dateTime('critical_informed_at')->nullable()->after('critical_informed');
            $table->foreignId('critical_informed_by')->nullable()->after('critical_informed_at')->constrained('users')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::table('lab_order_items', function (Blueprint $table) {
            $table->dropConstrainedForeignId('critical_informed_by');
            $table->dropColumn(['critical_note', 'critical_informed', 'critical_informed_at']);
        });
    }
};
