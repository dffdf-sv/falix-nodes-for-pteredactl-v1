<?php

namespace Pterodactyl\Http\Controllers\Api;

use Illuminate\Http\Request;
use Pterodactyl\Http\Controllers\Controller;
use Pterodactyl\Models\Server;

class FalixTerminalController extends Controller
{
    /**
     * A Shell can read and change every file in the container, so a delegated
     * user must have console access and the complete Pterodactyl file permission
     * set. Owners and root administrators pass these checks through ServerPolicy.
     */
    private const SHELL_REQUIRED_PERMISSIONS = [
        'control.console',
        'file.read',
        'file.read-content',
        'file.create',
        'file.update',
        'file.delete',
        'file.archive',
    ];
    public function issue(Request $request, string $identifier)
    {
        $user = $request->user();
        abort_unless($user, 401, 'Sign in to open the server Shell.');

        $server = Server::query()
            ->with('node')
            ->where('uuidShort', $identifier)
            ->first();

        abort_unless($server, 404, 'Server not found.');

        $mode = (string) $request->input('mode', 'live');
        abort_unless(in_array($mode, ['live', 'maintenance', 'maintenance-stop', 'maintenance-status'], true), 422, 'Invalid Shell mode.');

        foreach (self::SHELL_REQUIRED_PERMISSIONS as $permission) {
            abort_unless(
                $user->can($permission, $server),
                403,
                'Shell requires Console permission and all server file permissions. Ask the server owner to grant the full Shell permission set.'
            );
        }

        $fqdn = strtolower(rtrim(trim((string) optional($server->node)->fqdn), '.'));
        abort_unless(
            $fqdn !== '' && strlen($fqdn) <= 253
                && preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $fqdn),
            503,
            'The server node does not have a valid public FQDN configured.'
        );

        $secret = (string) config('falix-terminal.secret', '');
        abort_unless(strlen($secret) >= 64, 503, 'Falix Shell is not configured on this panel.');

        $claims = [
            'server_uuid' => strtolower((string) $server->uuid),
            'user_id' => (int) $user->id,
            'mode' => $mode,
            'exp' => time() + 60,
            'nonce' => bin2hex(random_bytes(16)),
        ];

        $encoded = rtrim(strtr(base64_encode(json_encode($claims, JSON_THROW_ON_ERROR)), '+/', '-_'), '=');
        $signature = hash_hmac('sha256', $encoded, $secret);

        return response()->json([
            'token' => $encoded . '.' . $signature,
            'socket_url' => 'wss://' . $fqdn . ':8090/',
            'expires_in' => 60,
            'idle_timeout_minutes' => 30,
            'working_directory' => '/home/container',
        ]);
    }
}
