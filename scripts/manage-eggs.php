<?php
declare(strict_types=1);

/**
 * Import and safely remove community eggs for Pterodactyl Panel v1.
 * Usage: php manage-eggs.php import|restore PANEL_DIR EGGS_DIR
 */

use Illuminate\Http\UploadedFile;
use Pterodactyl\Models\Egg;
use Pterodactyl\Models\Nest;
use Pterodactyl\Services\Eggs\Sharing\EggImporterService;
use Pterodactyl\Services\Eggs\EggDeletionService;
use Pterodactyl\Services\Nests\NestDeletionService;
use Pterodactyl\Exceptions\Service\HasActiveServersException;
use Pterodactyl\Exceptions\Service\Egg\HasChildrenException;
use Ramsey\Uuid\Uuid;

if (PHP_SAPI !== 'cli' || $argc < 4) {
    fwrite(STDERR, "Usage: php manage-eggs.php import|restore PANEL_DIR EGGS_DIR\n");
    exit(2);
}

$mode = $argv[1];
$panel = realpath($argv[2]);
$eggsRoot = realpath($argv[3]) ?: $argv[3];
if (!in_array($mode, ['import', 'restore'], true) || !$panel ||
    ($mode === 'import' && !is_dir($eggsRoot)) ||
    !is_file($panel . '/artisan') || !is_file($panel . '/vendor/autoload.php')) {
    fwrite(STDERR, "Invalid mode, panel directory, or missing Panel Composer dependencies.\n");
    exit(2);
}

require $panel . '/vendor/autoload.php';
$app = require $panel . '/bootstrap/app.php';
$kernel = $app->make(Illuminate\Contracts\Console\Kernel::class);
$kernel->bootstrap();

$stateDir = '/var/lib/falix-pterodactyl';
$manifestPath = $stateDir . '/managed-eggs.json';
if (!is_dir($stateDir) && !mkdir($stateDir, 0700, true) && !is_dir($stateDir)) {
    throw new RuntimeException("Cannot create state directory: {$stateDir}");
}
@chmod($stateDir, 0700);

$loadManifest = static function () use ($manifestPath): array {
    if (!is_file($manifestPath)) {
        return ['eggs' => [], 'nests' => []];
    }
    $data = json_decode((string) file_get_contents($manifestPath), true);
    if (!is_array($data)) {
        throw new RuntimeException("Managed egg manifest is invalid: {$manifestPath}");
    }
    return [
        'eggs' => is_array($data['eggs'] ?? null) ? $data['eggs'] : [],
        'nests' => is_array($data['nests'] ?? null) ? $data['nests'] : [],
    ];
};
$saveManifest = static function (array $manifest) use ($manifestPath): void {
    $tmp = $manifestPath . '.tmp';
    file_put_contents($tmp, json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n", LOCK_EX);
    chmod($tmp, 0600);
    rename($tmp, $manifestPath);
};

$manifest = $loadManifest();

if ($mode === 'import') {
    $sources = [
        'game-eggs' => 'Games',
        'application-eggs' => 'Applications',
        'generic-eggs' => 'Languages',
    ];
    $importer = $app->make(EggImporterService::class);
    $imported = 0;
    $skipped = 0;
    $failed = 0;

    foreach ($sources as $repository => $section) {
        $repoPath = $eggsRoot . '/' . $repository;
        if (!is_dir($repoPath)) {
            fwrite(STDERR, "Repository missing, skipped: {$repoPath}\n");
            continue;
        }

        $iterator = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($repoPath, FilesystemIterator::SKIP_DOTS)
        );
        foreach ($iterator as $fileInfo) {
            if (!$fileInfo->isFile() || strtolower($fileInfo->getExtension()) !== 'json') {
                continue;
            }

            $filePath = $fileInfo->getPathname();
            $relative = substr($filePath, strlen($repoPath) + 1);
            $parts = explode(DIRECTORY_SEPARATOR, $relative);
            if (count($parts) < 2 || str_starts_with($parts[0], '.')) {
                continue;
            }

            try {
                $json = json_decode((string) file_get_contents($filePath), true, 512, JSON_THROW_ON_ERROR);
                $format = $json['meta']['version'] ?? null;
                if (!in_array($format, ['PTDL_v1', 'PTDL_v2'], true) ||
                    empty($json['name']) || empty($json['author'])) {
                    $skipped++;
                    continue;
                }

                $category = trim(str_replace(['_', '-'], ' ', $parts[0]));
                $category = ucwords(preg_replace('/\s+/', ' ', $category));
                $nestName = $section . ' — ' . $category;

                $nest = Nest::query()->where('name', $nestName)->first();
                if (!$nest) {
                    $nest = Nest::query()->forceCreate([
                        'uuid' => Uuid::uuid4()->toString(),
                        'author' => 'support@pterodactyl.io',
                        'name' => $nestName,
                        'description' => "Community eggs imported from the official Pterodactyl {$section} catalogue.",
                    ]);
                    $manifest['nests'][(string) $nest->id] = [
                        'id' => (int) $nest->id,
                        'name' => $nestName,
                    ];
                    $saveManifest($manifest);
                }

                $existing = Egg::query()
                    ->where('nest_id', $nest->id)
                    ->where('name', $json['name'])
                    ->first();
                if ($existing) {
                    $skipped++;
                    continue;
                }

                $upload = new UploadedFile(
                    $filePath,
                    basename($filePath),
                    'application/json',
                    null,
                    true
                );
                $egg = $importer->handle($upload, (int) $nest->id);

                $manifest['eggs'][(string) $egg->id] = [
                    'id' => (int) $egg->id,
                    'nest_id' => (int) $nest->id,
                    'name' => $egg->name,
                    'source' => $repository . '/' . $relative,
                ];
                $saveManifest($manifest);
                $imported++;
                printf("IMPORTED  %-34s -> %s\n", $egg->name, $nestName);
            } catch (Throwable $exception) {
                $failed++;
                fprintf(STDERR, "FAILED    %s: %s\n", $relative, $exception->getMessage());
            }
        }
    }

    printf("\nEgg import complete. Imported: %d | Already present/unsupported: %d | Failed: %d\n",
        $imported, $skipped, $failed);
    printf("Restore tracking: %s\n", $manifestPath);
    exit($failed > 0 ? 1 : 0);
}

$eggDeletion = $app->make(EggDeletionService::class);
$nestDeletion = $app->make(NestDeletionService::class);
$removed = 0;
$blocked = 0;

foreach (array_reverse($manifest['eggs'], true) as $key => $record) {
    $id = (int) ($record['id'] ?? $key);
    try {
        $egg = Egg::query()->find($id);
        if ($egg) {
            $eggDeletion->handle($id);
            printf("REMOVED   Egg: %s (ID %d)\n", $record['name'] ?? $egg->name, $id);
            $removed++;
        }
        unset($manifest['eggs'][(string) $key]);
        $saveManifest($manifest);
    } catch (Throwable $exception) {
        $blocked++;
        fprintf(STDERR, "KEPT      Egg ID %d: %s\n", $id, $exception->getMessage());
    }
}

foreach ($manifest['nests'] as $key => $record) {
    $id = (int) ($record['id'] ?? $key);
    try {
        $nest = Nest::query()->withCount(['eggs', 'servers'])->find($id);
        if (!$nest) {
            unset($manifest['nests'][(string) $key]);
            $saveManifest($manifest);
            continue;
        }
        if ($nest->eggs_count > 0 || $nest->servers_count > 0) {
            $blocked++;
            fprintf(STDERR, "KEPT      Nest: %s still contains eggs or servers.\n", $nest->name);
            continue;
        }
        $nestDeletion->handle($id);
        printf("REMOVED   Nest: %s (ID %d)\n", $record['name'] ?? $nest->name, $id);
        unset($manifest['nests'][(string) $key]);
        $saveManifest($manifest);
    } catch (Throwable $exception) {
        $blocked++;
        fprintf(STDERR, "KEPT      Nest ID %d: %s\n", $id, $exception->getMessage());
    }
}

if (!$manifest['eggs'] && !$manifest['nests'] && is_file($manifestPath)) {
    unlink($manifestPath);
}
printf("\nEgg restore complete. Removed: %d | Kept safely: %d\n", $removed, $blocked);
exit($blocked > 0 ? 1 : 0);
