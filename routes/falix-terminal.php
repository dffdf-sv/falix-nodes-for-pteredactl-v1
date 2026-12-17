<?php

use Illuminate\\Support\\Facades\\Route;
use Pterodactyl\\Http\\Controllers\\Api\\FalixTerminalController;

Route::post('/falix/terminal/{identifier}/token', [FalixTerminalController::class, 'issue'])
    ->middleware('throttle:10,1');
