<?php

use Pterodactyl\Http\Controllers\Api\FalixModrinthController;
use Illuminate\Support\Facades\Route;

Route::get('/falix/modrinth/search', [FalixModrinthController::class, 'search'])
    ->middleware('throttle:60,1');

Route::get('/falix/modrinth/project/{project}/version', [FalixModrinthController::class, 'versions'])
    ->middleware('throttle:60,1');
