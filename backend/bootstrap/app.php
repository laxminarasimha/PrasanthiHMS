<?php

use App\Http\Middleware\LoginLimits;
use App\Http\Middleware\MoneyInOneStep;
use App\Http\Middleware\OnlyActor;
use App\Http\Middleware\RecordActivity;
use App\Http\Middleware\RequireAbility;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;
use Illuminate\Http\Request;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        $middleware->alias(['ability' => RequireAbility::class, 'actor' => OnlyActor::class, 'activity' => RecordActivity::class, 'money' => MoneyInOneStep::class, 'limits' => LoginLimits::class]);
        // Where a signed-out caller is sent. Laravel's own choice is a page named "login", which this server does not
        // have (the sign-in page is the web app's), so a signed-out call that did not ask for JSON failed as a server
        // error. An API call is answered 401 instead, always as JSON (shouldRenderJsonWhen below); anything else is
        // sent to the web app's sign-in page.
        $middleware->redirectGuestsTo(fn (Request $request) => $request->is('api/*') ? null : '/login');
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        $exceptions->shouldRenderJsonWhen(
            fn (Request $request) => $request->is('api/*') || $request->expectsJson(),
        );
        // A record named in the address that is no longer there (most often removed on another screen a moment
        // before): said in plain words, never the framework's "No query results for model [App\Models\…] 143".
        $exceptions->render(function (NotFoundHttpException $e, Request $request) {
            if ($request->is('api/*') && $e->getPrevious() instanceof ModelNotFoundException) {
                return response()->json(['message' => 'This is no longer there: it may have been removed on another screen. Read the page again to see it as it is now.'], 404);
            }

            return null;
        });
    })->create();
