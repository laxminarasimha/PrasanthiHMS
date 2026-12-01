<?php

namespace App\Support;

use App\Http\Controllers\Api\AdminController;
use App\Models\Setting;
use Illuminate\Support\Facades\DB;

/**
 * The order of the lines on an inpatient's final bill, kept for every bill (the owner, 2026-12-01: "there should be an
 * option to change the order of services we are giving in the bill"). Staff move a bill's lines up and down on its
 * print page; someone who can change Setup keeps that order, and from then on every final bill comes in it, and the
 * kinds on the break-up of services follow it. A line is named by its key on the print page (`summaryLines` in
 * pages/ipd/billParts.ts): the words of a charge typed or taken from the service list, the kind for the lines the app
 * writes itself, "pharmacy" for the pharmacy bills. A line the order does not name yet comes after the others.
 *
 * It is how the bills print, kept with the billing preferences: no bill, charge or payment is read or changed here.
 */
class IpdBillOrder
{
    /** Its name among the billing preferences. */
    public const KEY = 'ipd_bill_order';

    /** The most lines it remembers: far more than a hospital has services. */
    public const MOST = 300;

    /**
     * The order kept for every bill, first line to last; empty for the usual order (bed charges first, the rest as
     * they came on the bill).
     *
     * @return list<string>
     */
    public static function kept(): array
    {
        return self::clean(Setting::group('billing', AdminController::BILLING_DEFAULTS)[self::KEY] ?? []);
    }

    /**
     * Keeps the moves made to one bill's lines, and returns the order now kept for every bill. Made under a hold on
     * the billing preferences, so two people keeping an order at once each build on the other's.
     *
     * @param  list<string>  $lines  the bill's lines as they stood before they were moved
     * @param  list<array{line: string, way: string}>  $moves  each move of a line up or down, in the order made
     * @return list<string>
     */
    public static function keep(array $lines, array $moves): array
    {
        return self::change(fn (array $kept) => self::moved($kept, $lines, $moves));
    }

    /** Back to the usual order for every bill. */
    public static function forget(): void
    {
        self::change(fn () => []);
    }

    /**
     * The order kept so far with one bill's moves made in it. A line of the bill that the order does not have yet first
     * joins at the end, where the bill showed it. Each move then puts the line just before the bill's line above it (up)
     * or just after the one below it (down), and nothing else moves: a line that is not on this bill (an operation's,
     * on a bill without one) keeps its place, so the next bill that has it shows it where it was.
     *
     * @param  array<mixed>  $kept
     * @param  array<mixed>  $lines
     * @param  array<mixed>  $moves
     * @return list<string>
     */
    public static function moved(array $kept, array $lines, array $moves): array
    {
        $lines = self::clean($lines);
        $order = self::clean($kept);
        foreach ($lines as $line) {
            if (! in_array($line, $order, true)) {
                $order[] = $line;
            }
        }
        foreach ($moves as $move) {
            $line = is_array($move) ? ($move['line'] ?? null) : null;
            $way = is_array($move) ? ($move['way'] ?? null) : null;
            if (! is_string($line) || ! in_array($line, $lines, true) || ! in_array($way, ['up', 'down'], true)) {
                continue;
            }
            $up = $way === 'up';
            // The bill's lines as they now stand, and the one this line passes.
            $bill = array_values(array_filter($order, fn (string $key) => in_array($key, $lines, true)));
            $at = array_search($line, $bill, true);
            $past = $bill[$up ? $at - 1 : $at + 1] ?? null;
            if ($past === null) {
                continue;
            }
            array_splice($order, array_search($line, $order, true), 1);
            $to = array_search($past, $order, true);
            array_splice($order, $up ? $to : $to + 1, 0, [$line]);
        }
        // Past the most it remembers, the last lines that are not on this bill are let go.
        for ($at = count($order) - 1; count($order) > self::MOST && $at >= 0; $at--) {
            if (! in_array($order[$at], $lines, true)) {
                array_splice($order, $at, 1);
            }
        }

        return array_values($order);
    }

    /**
     * @param  callable(list<string>): list<string>  $next
     * @return list<string>
     */
    private static function change(callable $next): array
    {
        return DB::transaction(function () use ($next) {
            $saved = Setting::query()->lockForUpdate()->find('billing')?->value ?? [];
            $order = $next(self::clean($saved[self::KEY] ?? []));
            Setting::updateOrCreate(['key' => 'billing'], ['value' => array_merge(AdminController::BILLING_DEFAULTS, $saved, [self::KEY => $order])]);

            return $order;
        });
    }

    /**
     * Each line once, words only, in the order given.
     *
     * @return list<string>
     */
    private static function clean(mixed $lines): array
    {
        return is_array($lines) ? array_values(array_unique(array_filter($lines, fn ($line) => is_string($line) && $line !== ''))) : [];
    }
}
