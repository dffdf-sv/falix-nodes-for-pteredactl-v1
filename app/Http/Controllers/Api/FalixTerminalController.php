<?php

namespace Pterodactyl\\Http\\Controllers\\Api;

use Illuminate\\Http\\Request;
use Pterodactyl\\Http\\Controllers\\Controller;
use Pterodactyl\\Models\\Server;

class FalixTerminalController extends Controller
{
    /**
     * Issue a one-use, short-lived token for a Docker Shell session.
     *
     * Shell access is deliberately limited to the server owner and root
     * administrators. Pterodactyl's control.console permission is not
     * sufficient for a shell because a shell can modify every server file.
     */
    public function issue(Request $request, string $identifier)
    {
        $user = $request->user();
        abort_unless($user, 401, 'Sign in to open the server Shell.');

        $server = Server::query()
            ->with('node')
            ->where('uuidShort', $identifier)
            ->first();

        abort_unless($server, 404, 'Server not found.');
        abort_unless(
            $user->root_admin || (int) $server->owner_id === (int) $user->id,
            403,
            'Only the server owner or a panel administrator can open the Shell.'
        );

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
