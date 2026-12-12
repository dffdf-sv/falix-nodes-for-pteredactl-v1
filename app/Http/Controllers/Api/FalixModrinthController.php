<?php

namespace Pterodactyl\Http\Controllers\Api;

use Pterodactyl\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

class FalixModrinthController extends Controller
{
    private const USER_AGENT = 'dffdf-sv/falix-pterodactyl/1.1.1';

    public function search(Request $request)
    {
        $query = trim((string) $request->query('query', ''));
        if (mb_strlen($query) > 100) {
            return response()->json(['message' => 'Search query is too long.'], 422);
        }

        $limit = max(1, min(30, (int) $request->query('limit', 20)));
        $key = 'falix_modrinth_search_' . sha1($query . '|' . $limit);

        try {
            $data = Cache::remember($key, 90, function () use ($query, $limit) {
                $response = Http::acceptJson()
                    ->withHeaders(['User-Agent' => self::USER_AGENT])
                    ->timeout(15)
                    ->get('https://api.modrinth.com/v2/search', [
                        'query' => $query,
                        'limit' => $limit,
                        'facets' => json_encode([['project_type:mod']]),
                        'index' => 'relevance',
                    ]);

                if (!$response->successful()) {
                    throw new \RuntimeException('Modrinth search returned HTTP ' . $response->status());
                }

                return $response->json();
            });

            return response()->json($data);
        } catch (\Throwable $exception) {
            report($exception);
            return response()->json(['message' => 'Modrinth search is temporarily unavailable. Please try again shortly.'], 502);
        }
    }

    public function versions(Request $request, string $project)
    {
        if (!preg_match('/^[A-Za-z0-9_-]{1,128}$/', $project)) {
            return response()->json(['message' => 'Invalid Modrinth project identifier.'], 422);
        }

        $allowedLoaders = ['fabric', 'forge', 'neoforge', 'quilt'];
        $loaders = json_decode((string) $request->query('loaders', '[]'), true);
        $gameVersions = json_decode((string) $request->query('game_versions', '[]'), true);

        if (!is_array($loaders) || count($loaders) !== 1 || !in_array($loaders[0], $allowedLoaders, true)) {
            return response()->json(['message' => 'Choose a supported Minecraft mod loader.'], 422);
        }
        if (!is_array($gameVersions) || count($gameVersions) !== 1 || !is_string($gameVersions[0]) || !preg_match('/^[0-9A-Za-z._-]{1,20}$/', $gameVersions[0])) {
            return response()->json(['message' => 'Enter a valid Minecraft version.'], 422);
        }

        $loader = $loaders[0];
        $gameVersion = $gameVersions[0];
        $key = 'falix_modrinth_versions_' . sha1($project . '|' . $loader . '|' . $gameVersion);

        try {
            $data = Cache::remember($key, 120, function () use ($project, $loader, $gameVersion) {
                $response = Http::acceptJson()
                    ->withHeaders(['User-Agent' => self::USER_AGENT])
                    ->timeout(15)
                    ->get('https://api.modrinth.com/v2/project/' . rawurlencode($project) . '/version', [
                        'loaders' => json_encode([$loader]),
                        'game_versions' => json_encode([$gameVersion]),
                    ]);

                if (!$response->successful()) {
                    throw new \RuntimeException('Modrinth versions returned HTTP ' . $response->status());
                }

                return $response->json();
            });

            return response()->json($data);
        } catch (\Throwable $exception) {
            report($exception);
            return response()->json(['message' => 'Could not load compatible Modrinth versions. Please try again shortly.'], 502);
        }
    }
}
