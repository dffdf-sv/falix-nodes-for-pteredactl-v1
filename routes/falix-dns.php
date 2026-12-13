<?php

use Pterodactyl\Http\Controllers\Api\FalixDnsController;
use Illuminate\Support\Facades\Route;

Route::prefix('falix/dns')->middleware('throttle:30,1')->group(function () {
    Route::get('/settings', [FalixDnsController::class, 'settings']);
    Route::post('/settings', [FalixDnsController::class, 'saveSettings']);
    Route::get('/zones', [FalixDnsController::class, 'zones']);
    Route::post('/records', [FalixDnsController::class, 'createRecord']);
    Route::get('/records', [FalixDnsController::class, 'records']);
    Route::delete('/records/{record}', [FalixDnsController::class, 'deleteRecord']);

    // User-facing Networking page API. Server ownership is checked by the controller.
    Route::get('/network/servers', [FalixDnsController::class, 'networkServers']);
    Route::get('/network/zones', [FalixDnsController::class, 'networkZones']);
    Route::get('/bases', [FalixDnsController::class, 'bases']);
    Route::get('/network/bases', [FalixDnsController::class, 'networkBases']);
    Route::get('/network/subdomains', [FalixDnsController::class, 'networkSubdomains']);
    Route::post('/network/subdomains', [FalixDnsController::class, 'createNetworkSubdomain']);
    Route::post('/network/subdomains/{subdomainKey}/srv', [FalixDnsController::class, 'repairNetworkSubdomainSrv']);
    Route::delete('/network/subdomains/{subdomainKey}', [FalixDnsController::class, 'deleteNetworkSubdomain']);
    Route::get('/network/records', [FalixDnsController::class, 'networkRecords']);
    Route::post('/network/records', [FalixDnsController::class, 'createNetworkRecord']);
    Route::delete('/network/records/{recordKey}', [FalixDnsController::class, 'deleteNetworkRecord']);
});
