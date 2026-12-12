<?php

namespace Pterodactyl\Http\Controllers\Api;

use Pterodactyl\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\Allocation;

class FalixDnsController extends Controller
{
    private function admin(Request $request): void
    {
        abort_unless($request->user() && $request->user()->root_admin, 403, 'Only panel administrators can manage DNS providers.');
    }

    private function configPath(): string
    {
        return storage_path('app/private/falix-dns.enc');
    }

    private function readConfig(): array
    {
        $path = $this->configPath();
        if (!is_file($path)) return [];
        try { return json_decode(Crypt::decryptString(file_get_contents($path)), true) ?: []; }
        catch (\Throwable $e) { report($e); throw new \RuntimeException('DNS settings could not be decrypted. Check that APP_KEY has not changed.'); }
    }

    private function writeConfig(array $config): void
    {
        $path = $this->configPath();
        $directory = dirname($path);

        if (!is_dir($directory) && !@mkdir($directory, 0750, true) && !is_dir($directory)) {
            throw new \RuntimeException('Cannot create the private DNS settings folder. Check ownership of storage/app.');
        }

        $encrypted = Crypt::encryptString(json_encode($config, JSON_THROW_ON_ERROR));
        $temporary = $path . '.tmp.' . bin2hex(random_bytes(6));

        try {
            $written = @file_put_contents($temporary, $encrypted, LOCK_EX);
            if ($written === false || $written !== strlen($encrypted)) {
                throw new \RuntimeException('Cannot write encrypted DNS settings. The PHP web-server user needs write access to storage/app/private.');
            }

            @chmod($temporary, 0600);
            if (!@rename($temporary, $path)) {
                throw new \RuntimeException('Cannot replace encrypted DNS settings. Check ownership and permissions of storage/app/private/falix-dns.enc.');
            }

            @chmod($path, 0600);
        } finally {
            if (is_file($temporary)) {
                @unlink($temporary);
            }
        }
    }

    public function settings(Request $request)
    {
        $this->admin($request);
        $config = $this->readConfig();
        return response()->json([
            'dynu' => ['configured' => !empty($config['dynu']['api_key'])],
            'cloudns' => ['configured' => !empty($config['cloudns']['auth_id']) && !empty($config['cloudns']['auth_password'])],
            'allowed_zones' => $config['allowed_zones'] ?? [],
        ]);
    }

    public function saveSettings(Request $request)
    {
        $this->admin($request);
        $data = $request->validate([
            'dynu_api_key' => 'nullable|string|max:500',
            'cloudns_auth_id' => 'nullable|string|max:100',
            'cloudns_auth_type' => 'nullable|in:auth-id,sub-auth-id',
            'cloudns_auth_password' => 'nullable|string|max:500',
            'allowed_zones' => 'sometimes|array|max:50',
            'allowed_zones.*' => 'string|max:253',
        ]);
        try {
            $config = $this->readConfig();
        if (array_key_exists('dynu_api_key', $data) && $data['dynu_api_key'] !== null && $data['dynu_api_key'] !== '') $config['dynu']['api_key'] = $data['dynu_api_key'];
        if (!empty($data['cloudns_auth_id'])) $config['cloudns']['auth_id'] = $data['cloudns_auth_id'];
        if (!empty($data['cloudns_auth_type'])) $config['cloudns']['auth_type'] = $data['cloudns_auth_type'];
        if (!empty($data['cloudns_auth_password'])) $config['cloudns']['auth_password'] = $data['cloudns_auth_password'];
        if (array_key_exists('allowed_zones', $data)) {
            $config['allowed_zones'] = array_values(array_unique(array_filter(array_map(
                static fn ($zone) => strtolower(rtrim(trim($zone), '.')),
                $data['allowed_zones']
            ))));
        }
        $this->writeConfig($config);
        return response()->json(['success' => true, 'dynu_configured' => !empty($config['dynu']['api_key']), 'cloudns_configured' => !empty($config['cloudns']['auth_id']) && !empty($config['cloudns']['auth_password'])]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => 'Could not save DNS settings. Check that the PHP web-server user can write to storage/app/private and that APP_KEY is unchanged.'], 500);
        }
    }

    private function credentials(string $provider): array
    {
        $c = $this->readConfig()[$provider] ?? [];
        if ($provider === 'dynu' && empty($c['api_key'])) throw new \RuntimeException('Dynu API key is not configured.');
        if ($provider === 'cloudns' && (empty($c['auth_id']) || empty($c['auth_password']))) throw new \RuntimeException('ClouDNS API credentials are not configured.');
        return $c;
    }

    private function dynu(array $credentials, string $method, string $path, array $data = [])
    {
        $request = Http::acceptJson()->withHeaders(['API-Key' => $credentials['api_key']])->timeout(20);
        $response = $method === 'GET' ? $request->get('https://api.dynu.com/v2'.$path, $data)
            : ($method === 'DELETE' ? $request->delete('https://api.dynu.com/v2'.$path, $data) : $request->post('https://api.dynu.com/v2'.$path, $data));
        if (!$response->successful()) throw new \RuntimeException('Dynu API returned HTTP '.$response->status().': '.substr($response->body(), 0, 300));
        return $response->json() ?? [];
    }

    /**
     * ClouDNS accepts a fixed set of TTLs starting at 60 seconds.
     * If an account rejects custom TTLs, retry with its common 1-hour default.
     */
    private function cloudnsAddRecord(array $credentials, array $data, int $requestedTtl): array
    {
        $supported = [60, 300, 900, 1800, 3600, 21600, 43200, 86400, 172800, 259200, 604800, 1209600, 2592000];
        $ttl = 2592000;
        foreach ($supported as $candidate) {
            if ($requestedTtl <= $candidate) {
                $ttl = $candidate;
                break;
            }
        }

        $data['ttl'] = $ttl;
        try {
            return [$this->cloudns($credentials, 'add-record', $data), $ttl];
        } catch (\Throwable $e) {
            if ($ttl === 3600 || stripos($e->getMessage(), 'ttl') === false) {
                throw $e;
            }

            $data['ttl'] = 3600;
            return [$this->cloudns($credentials, 'add-record', $data), 3600];
        }
    }

    private function cloudns(array $credentials, string $endpoint, array $data = [])
    {
        $data[$credentials['auth_type'] ?? 'auth-id'] = $credentials['auth_id'];
        $data['auth-password'] = $credentials['auth_password'];
        $response = Http::asForm()->acceptJson()->timeout(20)->post('https://api.cloudns.net/dns/'.$endpoint.'.json', $data);
        if (!$response->successful()) throw new \RuntimeException('ClouDNS API returned HTTP '.$response->status().'.');
        $json = $response->json();
        if (isset($json['status']) && strtolower((string)$json['status']) !== 'success') {
            throw new \RuntimeException($json['statusDescription'] ?? 'ClouDNS rejected the request.');
        }
        return $json;
    }

    public function zones(Request $request)
    {
        $this->admin($request);
        $provider = $request->query('provider', 'dynu');
        try {
            if ($provider === 'dynu') {
                $data = $this->dynu($this->credentials('dynu'), 'GET', '/dns');
                return response()->json(['zones' => $this->providerZones('dynu')]);
            }
            if ($provider === 'cloudns') {
                $data = $this->cloudns($this->credentials('cloudns'), 'list-zones', ['page' => 1, 'rows-per-page' => 100]);
                return response()->json(['zones' => $this->providerZones('cloudns')]);
            }
            return response()->json(['message' => 'Unknown DNS provider.'], 422);
        } catch (\Throwable $e) { report($e); return response()->json(['message' => $e->getMessage()], 502); }
    }

    public function records(Request $request)
    {
        $this->admin($request);
        $data = $request->validate(['provider'=>'required|in:dynu,cloudns','zone'=>'required|string|max:253','zone_id'=>'nullable|string|max:80']);
        try {
            if ($data['provider'] === 'dynu') {
                $id = $data['zone_id'] ?: $data['zone'];
                $records = $this->dynu($this->credentials('dynu'), 'GET', '/dns/'.rawurlencode($id).'/record');
                return response()->json(['records' => $records]);
            }
            $records = $this->cloudns($this->credentials('cloudns'), 'list-records', ['domain-name'=>$data['zone'], 'page'=>1, 'rows-per-page'=>100]);
            return response()->json(['records' => $records]);
        } catch (\Throwable $e) { report($e); return response()->json(['message'=>$e->getMessage()], 502); }
    }

    public function createRecord(Request $request)
    {
        $this->admin($request);
        $data = $request->validate([
            'provider'=>'required|in:dynu,cloudns','zone'=>'required|string|max:253','zone_id'=>'nullable|string|max:80',
            'host'=>'required|string|max:253','type'=>'required|in:A,AAAA,CNAME,TXT,MX,SRV','value'=>'required|string|max:2000',
            'ttl'=>'nullable|integer|min:30|max:2592000','priority'=>'nullable|integer|min:0|max:65535',
        ]);
        if (!preg_match('/^(?:@|\\*|[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*)$/', $data['host'])) return response()->json(['message'=>'Invalid host name.'], 422);
        try {
            if ($data['provider'] === 'dynu') {
                $id = $data['zone_id'] ?: $data['zone'];
                $body = ['domainName'=>$data['zone'],'nodeName'=>$data['host']==='@'?'':$data['host'],'recordType'=>$data['type'],'ttl'=>$data['ttl'] ?? 30,'state'=>true];
                if ($data['type']==='A') $body['ipv4Address']=$data['value'];
                elseif ($data['type']==='AAAA') $body['ipv6Address']=$data['value'];
                elseif ($data['type']==='CNAME') $body['hostname']=$data['value'];
                elseif ($data['type']==='TXT') $body['text']=$data['value'];
                else $body['text']=$data['value'];
                if (isset($data['priority'])) $body['priority']=$data['priority'];
                $result=$this->dynu($this->credentials('dynu'),'POST','/dns/'.rawurlencode($id).'/record',$body);
            } else {
                [$result] = $this->cloudnsAddRecord($this->credentials('cloudns'), [
                    'domain-name'=>$data['zone'],'host'=>$data['host'],'type'=>$data['type'],'record'=>$data['value'],
                    'priority'=>$data['priority'] ?? 0,
                ], (int) ($data['ttl'] ?? 30));
            }
            return response()->json(['success'=>true,'result'=>$result],201);
        } catch (\Throwable $e) { report($e); return response()->json(['message'=>$e->getMessage()],502); }
    }

    public function deleteRecord(Request $request, string $record)
    {
        $this->admin($request);
        $data=$request->validate(['provider'=>'required|in:dynu,cloudns','zone'=>'required|string|max:253','zone_id'=>'nullable|string|max:80']);
        try {
            if ($data['provider']==='dynu') {
                $id=$data['zone_id'] ?: $data['zone'];
                $result=$this->dynu($this->credentials('dynu'),'DELETE','/dns/'.rawurlencode($id).'/record/'.rawurlencode($record));
            } else {
                $result=$this->cloudns($this->credentials('cloudns'),'delete-record',['domain-name'=>$data['zone'],'record-id'=>$record]);
            }
            return response()->json(['success'=>true,'result'=>$result]);
        } catch (\Throwable $e) { report($e); return response()->json(['message'=>$e->getMessage()],502); }
    }

    /**
     * Return servers the current account is allowed to manage from the client UI.
     * Ordinary users see only their own servers; root administrators can troubleshoot all.
     */
    public function networkServers(Request $request)
    {
        $user = $request->user();
        abort_unless($user, 401);

        $query = Server::query()->orderBy('name');
        if (!$user->root_admin) {
            $query->where(function ($scope) use ($user) {
                $scope->where('owner_id', $user->id)
                    ->orWhereHas('subusers', static fn ($subusers) => $subusers->where('user_id', $user->id));
            });
        }

        return response()->json([
            'servers' => $query->get(['uuid', 'uuidShort', 'name'])->map(static fn ($server) => [
                'uuid' => $server->uuid,
                'identifier' => $server->uuidShort,
                'name' => $server->name,
            ])->values(),
        ]);
    }

    private function networkServer(Request $request, string $identifier): Server
    {
        $user = $request->user();
        abort_unless($user, 401);

        $query = Server::query()->where('uuidShort', $identifier);
        if (!$user->root_admin) {
            $query->where(function ($scope) use ($user) {
                $scope->where('owner_id', $user->id)
                    ->orWhereHas('subusers', static fn ($subusers) => $subusers->where('user_id', $user->id));
            });
        }

        $server = $query->first();
        abort_unless($server, 404, 'Server not found or you do not own it.');
        return $server;
    }

    private function providerZones(string $provider): array
    {
        if ($provider === 'dynu') {
            $data = $this->dynu($this->credentials('dynu'), 'GET', '/dns');
            $items = $data['domains'] ?? $data;
        } elseif ($provider === 'cloudns') {
            $data = $this->cloudns($this->credentials('cloudns'), 'list-zones', ['page' => 1, 'rows-per-page' => 100]);
            $items = $data['zones'] ?? $data;
        } else {
            throw new \InvalidArgumentException('Unknown DNS provider.');
        }

        if (!is_array($items)) return [];

        $zones = [];
        foreach ($items as $key => $item) {
            if (is_string($item)) {
                $name = strtolower(rtrim(trim($item), '.'));
                $id = is_numeric($key) ? $name : (string) $key;
            } elseif (is_array($item)) {
                $fallbackName = is_string($key) && str_contains($key, '.') ? $key : '';
                $name = (string) ($item['name'] ?? $item['domain'] ?? $item['domain_name'] ?? $item['domain-name'] ?? $item['zone'] ?? $fallbackName);
                $id = (string) ($item['id'] ?? $item['dnsId'] ?? $item['domainId'] ?? $item['domain-id'] ?? $item['zoneId'] ?? (is_numeric($key) ? $key : $name));
                $name = strtolower(rtrim(trim($name), '.'));
            } else {
                continue;
            }

            if ($name !== '') $zones[$name] = ['id' => $id ?: $name, 'name' => $name];
        }

        return array_values($zones);
    }

    private function providerRecords(string $provider, string $zoneId, string $zone): array
    {
        if ($provider === 'dynu') {
            $data = $this->dynu($this->credentials('dynu'), 'GET', '/dns/' . rawurlencode($zoneId) . '/record');
        } else {
            $data = $this->cloudns($this->credentials('cloudns'), 'list-records', [
                'domain-name' => $zone,
                'page' => 1,
                'rows-per-page' => 100,
            ]);
        }

        $items = $data['records'] ?? $data;
        if (!is_array($items)) return [];
        if (!array_is_list($items)) $items = array_values($items);
        return array_values(array_filter($items, 'is_array'));
    }

    private function recordHost(array $record, string $zone): string
    {
        $host = strtolower(rtrim((string) ($record['nodeName'] ?? $record['node_name'] ?? $record['host'] ?? $record['name'] ?? ''), '.'));
        $zone = strtolower($zone);
        if ($host === '' || $host === '@') return '';
        if ($host === $zone) return '';
        if (str_ends_with($host, '.' . $zone)) {
            return substr($host, 0, -strlen('.' . $zone));
        }
        return $host;
    }

    private function remoteRecordId(array $result, array $records, string $host, string $type, string $zone): ?string
    {
        foreach (['id', 'recordId', 'record-id', 'record_id'] as $key) {
            if (!empty($result[$key])) return (string) $result[$key];
        }

        foreach (['data', 'record', 'result'] as $nested) {
            if (isset($result[$nested]) && is_array($result[$nested])) {
                foreach (['id', 'recordId', 'record-id', 'record_id'] as $key) {
                    if (!empty($result[$nested][$key])) return (string) $result[$nested][$key];
                }
            }
        }

        foreach ($records as $record) {
            $recordHost = $this->recordHost($record, $zone);
            $recordType = strtoupper((string) ($record['recordType'] ?? $record['record_type'] ?? $record['type'] ?? ''));
            $id = $record['id'] ?? $record['recordId'] ?? $record['record-id'] ?? $record['record_id'] ?? null;
            if ($id !== null && $recordHost === strtolower($host) && $recordType === strtoupper($type)) {
                return (string) $id;
            }
        }

        return null;
    }

    public function networkZones(Request $request)
    {
        $provider = $request->query('provider', 'dynu');
        abort_unless(in_array($provider, ['dynu', 'cloudns'], true), 422, 'Unknown DNS provider.');

        try {
            $config = $this->readConfig();
            $allowed = array_map('strtolower', $config['allowed_zones'] ?? []);
            if (empty($allowed)) {
                return response()->json(['zones' => [], 'message' => 'No domains have been enabled by the panel administrator yet.']);
            }

            $zones = array_values(array_filter($this->providerZones($provider), static fn ($zone) => in_array($zone['name'], $allowed, true)));
            return response()->json(['zones' => $zones]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function networkRecords(Request $request)
    {
        $data = $request->validate(['server' => 'required|string|max:64']);
        $server = $this->networkServer($request, $data['server']);
        $records = $this->readConfig()['server_records'][$server->uuid] ?? [];

        return response()->json([
            'records' => array_values(array_map(static function ($record, $key) {
                return [
                    'key' => $key,
                    'provider' => $record['provider'],
                    'zone' => $record['zone'],
                    'host' => $record['host'],
                    'fqdn' => $record['fqdn'],
                    'type' => $record['type'],
                    'value' => $record['value'],
                    'port' => $record['port'] ?? null,
                    'ttl' => $record['ttl'],
                ];
            }, $records, array_keys($records))),
        ]);
    }

    public function createNetworkRecord(Request $request)
    {
        $data = $request->validate([
            'server' => 'required|string|max:64',
            'allocation_id' => 'nullable|integer|min:1',
            'set_allocation_alias' => 'sometimes|boolean',
            'provider' => 'required|in:dynu,cloudns',
            'zone' => 'required|string|max:253',
            'host' => 'required|string|max:100',
            'type' => 'required|in:A,AAAA,CNAME,TXT,SRV',
            'value' => 'required|string|max:253',
            'ttl' => 'nullable|integer|min:30|max:2592000',
            'priority' => 'required_if:type,SRV|nullable|integer|min:0|max:65535',
            'weight' => 'required_if:type,SRV|nullable|integer|min:0|max:65535',
            'port' => 'required_if:type,SRV|nullable|integer|min:1|max:65535',
        ]);

        $server = $this->networkServer($request, $data['server']);
        $provider = $data['provider'];
        $zone = strtolower(rtrim(trim($data['zone']), '.'));
        $host = strtolower(trim($data['host']));
        $type = $data['type'];

        $validHost = $type === 'SRV'
            ? (bool) preg_match('/^_[A-Za-z0-9-]{1,62}\._(?:tcp|udp|tls)$/i', $host)
            : (bool) preg_match('/^(?=.{1,180}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/', $host);
        if (!$validHost) {
            return response()->json(['message' => $type === 'SRV'
                ? 'Use an SRV host like _minecraft._tcp.'
                : 'Use valid subdomain parts, such as play, survival, or play.eu.'], 422);
        }

        if ($type === 'A' && filter_var($data['value'], FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
            return response()->json(['message' => 'Enter a valid IPv4 address for an A record.'], 422);
        }
        if ($type === 'AAAA' && filter_var($data['value'], FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
            return response()->json(['message' => 'Enter a valid IPv6 address for an AAAA record.'], 422);
        }
        if (in_array($type, ['CNAME', 'SRV'], true) && !preg_match('/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.?$/', $data['value'])) {
            return response()->json(['message' => 'Enter a valid target hostname.'], 422);
        }

        $config = $this->readConfig();
        $allowed = array_map('strtolower', $config['allowed_zones'] ?? []);
        abort_unless(in_array($zone, $allowed, true), 403, 'This domain is not enabled for user subdomains.');

        $aliasRollback = null;
        try {
            $zoneInfo = collect($this->providerZones($provider))->firstWhere('name', $zone);
            if (!$zoneInfo) return response()->json(['message' => 'That domain is not available from the configured DNS provider.'], 422);

            $allRecords = $config['server_records'] ?? [];
            foreach ($allRecords as $serverRecords) {
                foreach ($serverRecords as $existing) {
                    if (($existing['provider'] ?? '') === $provider
                        && strtolower($existing['zone'] ?? '') === $zone
                        && strtolower($existing['host'] ?? '') === $host
                        && (($existing['type'] ?? '') === 'CNAME' || $type === 'CNAME' || ($existing['type'] ?? '') === $type)) {
                        return response()->json(['message' => 'That hostname already has a managed DNS record. Choose another host or record type.'], 409);
                    }
                }
            }

            $remoteRecords = $this->providerRecords($provider, $zoneInfo['id'], $zone);
            foreach ($remoteRecords as $existing) {
                if ($this->recordHost($existing, $zone) !== $host) continue;
                $existingType = strtoupper((string) ($existing['recordType'] ?? $existing['record_type'] ?? $existing['type'] ?? ''));
                if ($existingType === 'CNAME' || $type === 'CNAME' || $existingType === $type) {
                    return response()->json(['message' => 'A DNS record already exists for that hostname. Choose another host or remove the existing record first.'], 409);
                }
            }

            $ttl = (int) ($data['ttl'] ?? 30);
            if ($provider === 'dynu') {
                $body = [
                    'domainName' => $zone,
                    'nodeName' => $host,
                    'recordType' => $type,
                    'ttl' => $ttl,
                    'state' => true,
                ];
                if ($type === 'A') $body['ipv4Address'] = $data['value'];
                elseif ($type === 'AAAA') $body['ipv6Address'] = $data['value'];
                elseif ($type === 'CNAME') $body['hostname'] = rtrim($data['value'], '.');
                elseif ($type === 'TXT') $body['text'] = $data['value'];
                else {
                    $body['target'] = rtrim($data['value'], '.');
                    $body['priority'] = (int) $data['priority'];
                    $body['weight'] = (int) $data['weight'];
                    $body['port'] = (int) $data['port'];
                }
                $result = $this->dynu($this->credentials('dynu'), 'POST', '/dns/' . rawurlencode($zoneInfo['id']) . '/record', $body);
            } else {
                [$result, $ttl] = $this->cloudnsAddRecord($this->credentials('cloudns'), [
                    'domain-name' => $zone,
                    'host' => $host,
                    'type' => $type,
                    'record' => rtrim($data['value'], '.'),
                    'priority' => $data['priority'] ?? 0,
                    'weight' => $data['weight'] ?? 0,
                    'port' => $data['port'] ?? 0,
                ], $ttl);
            }

            $remoteId = $this->remoteRecordId($result, [], $host, $type, $zone);
            if (!$remoteId) {
                $after = $this->providerRecords($provider, $zoneInfo['id'], $zone);
                $remoteId = $this->remoteRecordId([], $after, $host, $type, $zone);
            }
            if (!$remoteId) {
                throw new \RuntimeException('The DNS provider did not return a record ID. Check the provider dashboard before retrying.');
            }

            $key = substr(hash('sha256', $server->uuid . '|' . $provider . '|' . $zone . '|' . $host . '|' . $type), 0, 32);
            $config['server_records'][$server->uuid][$key] = [
                'owner_id' => $server->owner_id,
                'server_uuid' => $server->uuid,
                'provider' => $provider,
                'zone' => $zone,
                'zone_id' => $zoneInfo['id'],
                'host' => $host,
                'fqdn' => $host . '.' . $zone,
                'type' => $type,
                'value' => $data['value'],
                'port' => $type === 'SRV' ? (int) $data['port'] : null,
                'ttl' => $ttl,
                'remote_id' => $remoteId,
            ];
            $aliasUpdated = false;
            $aliasWarning = null;
            if (($data['set_allocation_alias'] ?? false) && in_array($type, ['A', 'AAAA'], true)) {
                if (empty($data['allocation_id'])) {
                    $aliasWarning = 'The DNS address was created, but no allocation was supplied for the IP Alias update.';
                } else {
                    $allocation = Allocation::query()
                        ->where('id', (int) $data['allocation_id'])
                        ->where('server_id', $server->id)
                        ->first();

                    if (!$allocation) {
                        $aliasWarning = 'The DNS address was created, but the selected allocation is not assigned to this server. The IP Alias was not changed.';
                    } else {
                        $allocationKey = (string) $allocation->id;
                        $fqdn = $host . '.' . $zone;
                        $previousAlias = $allocation->ip_alias;
                        $aliasState = $config['allocation_aliases'][$allocationKey] ?? null;
                        $originalAlias = is_array($aliasState)
                            && ($aliasState['server_uuid'] ?? null) === $server->uuid
                            && ($aliasState['current_alias'] ?? null) === $previousAlias
                                ? ($aliasState['original_alias'] ?? null)
                                : $previousAlias;

                        $allocation->forceFill(['ip_alias' => $fqdn])->save();
                        $aliasRollback = ['allocation' => $allocation, 'alias' => $previousAlias];
                        $config['allocation_aliases'][$allocationKey] = [
                            'server_uuid' => $server->uuid,
                            'original_alias' => $originalAlias,
                            'current_alias' => $fqdn,
                            'record_key' => $key,
                        ];
                        $config['server_records'][$server->uuid][$key]['allocation_id'] = $allocation->id;
                        $config['server_records'][$server->uuid][$key]['allocation_alias'] = $fqdn;
                        $aliasUpdated = true;
                    }
                }
            }

            $this->writeConfig($config);
            $aliasRollback = null;

            return response()->json(['success' => true, 'alias_updated' => $aliasUpdated, 'alias_warning' => $aliasWarning, 'record' => [
                'key' => $key,
                'fqdn' => $host . '.' . $zone,
                'type' => $type,
                'value' => $data['value'],
                'ttl' => $ttl,
            ]], 201);
        } catch (\Throwable $e) {
            if (is_array($aliasRollback ?? null) && isset($aliasRollback['allocation'])) {
                try {
                    $aliasRollback['allocation']->forceFill(['ip_alias' => $aliasRollback['alias']])->save();
                } catch (\Throwable $rollbackError) {
                    report($rollbackError);
                }
            }
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function deleteNetworkRecord(Request $request, string $recordKey)
    {
        $data = $request->validate(['server' => 'required|string|max:64']);
        $server = $this->networkServer($request, $data['server']);
        $config = $this->readConfig();
        $record = $config['server_records'][$server->uuid][$recordKey] ?? null;

        abort_unless($record && (int) ($record['owner_id'] ?? 0) === (int) $server->owner_id, 404, 'Managed DNS record not found.');

        try {
            if ($record['provider'] === 'dynu') {
                $result = $this->dynu($this->credentials('dynu'), 'DELETE',
                    '/dns/' . rawurlencode($record['zone_id']) . '/record/' . rawurlencode($record['remote_id']));
            } else {
                $result = $this->cloudns($this->credentials('cloudns'), 'delete-record', [
                    'domain-name' => $record['zone'],
                    'record-id' => $record['remote_id'],
                ]);
            }

            if (!empty($record['allocation_id'])) {
                $allocationKey = (string) $record['allocation_id'];
                $aliasState = $config['allocation_aliases'][$allocationKey] ?? null;
                if (is_array($aliasState)
                    && ($aliasState['server_uuid'] ?? null) === $server->uuid
                    && ($aliasState['record_key'] ?? null) === $recordKey) {
                    $allocation = Allocation::query()
                        ->where('id', (int) $record['allocation_id'])
                        ->where('server_id', $server->id)
                        ->first();
                    if ($allocation && (string) ($allocation->ip_alias ?? '') === (string) ($aliasState['current_alias'] ?? '')) {
                        $allocation->forceFill(['ip_alias' => $aliasState['original_alias'] ?? null])->save();
                    }
                    unset($config['allocation_aliases'][$allocationKey]);
                }
            }

            unset($config['server_records'][$server->uuid][$recordKey]);
            if (empty($config['server_records'][$server->uuid])) unset($config['server_records'][$server->uuid]);
            $this->writeConfig($config);

            return response()->json(['success' => true]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

}
