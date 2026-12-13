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

        $encrypted = @file_get_contents($path);
        if ($encrypted === false || $encrypted === '') {
            throw new \RuntimeException('The encrypted DNS settings file exists but PHP cannot read it or it is empty: ' . $path);
        }

        try {
            $decoded = json_decode(Crypt::decryptString($encrypted), true, 512, JSON_THROW_ON_ERROR);
            if (!is_array($decoded)) {
                throw new \UnexpectedValueException('The decrypted DNS settings are not a JSON object.');
            }

            return $decoded;
        } catch (\Throwable $e) {
            report($e);
            throw new \RuntimeException(
                'Cannot decrypt the DNS settings file. It may have been edited/corrupted or it may have been encrypted with a different Laravel APP_KEY. Restore a valid backup or restore the original APP_KEY.',
                0,
                $e
            );
        }
    }

    private function writeConfig(array $config): void
    {
        $path = $this->configPath();
        $directory = dirname($path);

        if (!is_dir($directory) && !@mkdir($directory, 0750, true) && !is_dir($directory)) {
            throw new \RuntimeException('PHP cannot create the DNS settings folder: ' . $directory);
        }

        if (!is_writable($directory)) {
            throw new \RuntimeException('PHP-FPM cannot write to ' . $directory . '. Set its owner to the PHP-FPM worker user and permissions to 0750.');
        }

        $encrypted = Crypt::encryptString(json_encode($config, JSON_THROW_ON_ERROR));
        $temporary = @tempnam($directory, '.falix-dns-');
        if ($temporary === false) {
            throw new \RuntimeException('PHP-FPM could not create a temporary DNS settings file in ' . $directory . '. Check directory ownership and permissions.');
        }

        try {
            $written = @file_put_contents($temporary, $encrypted, LOCK_EX);
            if ($written === false || $written !== strlen($encrypted)) {
                throw new \RuntimeException('PHP-FPM could not write the temporary DNS settings file: ' . $temporary);
            }

            if (!@chmod($temporary, 0600)) {
                throw new \RuntimeException('PHP-FPM could not set private permissions on the temporary DNS settings file.');
            }

            if (!@rename($temporary, $path)) {
                throw new \RuntimeException('PHP-FPM could not replace ' . $path . '. Check that the containing directory is writable and that the file is not on a read-only mount.');
            }

            if (!@chmod($path, 0600)) {
                throw new \RuntimeException('DNS settings were written, but PHP-FPM could not set the file permissions to 0600: ' . $path);
            }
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
            'allowed_bases' => $config['allowed_bases'] ?? ['dynu' => [], 'cloudns' => []],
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
            'allowed_bases' => 'sometimes|array',
            'allowed_bases.dynu' => 'sometimes|array|max:100',
            'allowed_bases.dynu.*' => 'string|max:253',
            'allowed_bases.cloudns' => 'sometimes|array|max:100',
            'allowed_bases.cloudns.*' => 'string|max:253',
        ]);
        try {
            $config = $this->readConfig();
        if (array_key_exists('dynu_api_key', $data) && $data['dynu_api_key'] !== null && $data['dynu_api_key'] !== '') $config['dynu']['api_key'] = $data['dynu_api_key'];
        if (!empty($data['cloudns_auth_id'])) $config['cloudns']['auth_id'] = $data['cloudns_auth_id'];
        if (!empty($data['cloudns_auth_type'])) $config['cloudns']['auth_type'] = $data['cloudns_auth_type'];
        if (!empty($data['cloudns_auth_password'])) $config['cloudns']['auth_password'] = $data['cloudns_auth_password'];
        if (array_key_exists('allowed_bases', $data)) {
            $config['allowed_bases'] = [
                'dynu' => array_values(array_unique(array_map(static fn ($name) => strtolower(trim($name, " .\t\n\r\0\x0B")), $data['allowed_bases']['dynu'] ?? []))),
                'cloudns' => array_values(array_unique(array_map(static fn ($name) => strtolower(trim($name, " .\t\n\r\0\x0B")), $data['allowed_bases']['cloudns'] ?? []))),
            ];
        }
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
            return response()->json(['message' => 'Could not save DNS settings: ' . $e->getMessage()'], 500);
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
        // Dynu v2 requires JSON bodies. Make this explicit so SRV integer
        // fields (especially "port") are never silently form-encoded or lost.
        $request = Http::asJson()->acceptJson()->withHeaders(['API-Key' => $credentials['api_key']])->timeout(20);
        $url = 'https://api.dynu.com/v2' . $path;
        $response = $method === 'GET' ? $request->get($url, $data)
            : ($method === 'DELETE' ? $request->delete($url, $data) : $request->post($url, $data));

        if (!$response->successful()) {
            throw new \RuntimeException('Dynu API returned HTTP ' . $response->status() . ': ' . substr($response->body(), 0, 300));
        }

        $json = $response->json();
        if (!is_array($json)) {
            throw new \RuntimeException('Dynu returned an invalid JSON response for ' . $path . '.');
        }

        // Dynu may return API-level statusCode errors inside HTTP 200 responses.
        if (isset($json['statusCode']) && (int) $json['statusCode'] !== 200) {
            $detail = $json['message'] ?? $json['error'] ?? $json['type'] ?? 'Unknown Dynu API error';
            throw new \RuntimeException('Dynu API error (' . (int) $json['statusCode'] . '): ' . (is_scalar($detail) ? (string) $detail : json_encode($detail)));
        }

        return $json;
    }

    /**
     * Normalize Dynu v2's DNS-record list response.
     */
    private function dynuSrvRecords(array $credentials, string $serviceId): array
    {
        $data = $this->dynu($credentials, 'GET', '/dns/' . rawurlencode($serviceId) . '/record');

        // Dynu v2's actual list envelope is {"statusCode":200,"dnsRecords":[...]}.
        // Older response variants are retained as fallbacks for compatibility.
        $items = $data['dnsRecords'] ?? $data['records'] ?? $data['data'] ?? $data;
        if (is_array($items) && isset($items['dnsRecords']) && is_array($items['dnsRecords'])) {
            $items = $items['dnsRecords'];
        } elseif (is_array($items) && isset($items['records']) && is_array($items['records'])) {
            $items = $items['records'];
        }
        if (!is_array($items)) return [];
        if (!array_is_list($items)) {
            if (isset($items['recordType']) || isset($items['record_type']) || isset($items['type'])) {
                $items = [$items];
            } else {
                $items = array_values($items);
            }
        }

        return array_values(array_filter($items, static function ($record) {
            return is_array($record)
                && strtoupper((string) ($record['recordType'] ?? $record['record_type'] ?? $record['type'] ?? '')) === 'SRV';
        }));
    }

    private function dynuSrvPort(array $record): ?int
    {
        if (array_key_exists('port', $record) && is_numeric($record['port'])) {
            return (int) $record['port'];
        }

        // Dynu's SRV RDATA uses priority weight port target.
        $content = (string) ($record['content'] ?? '');
        if (preg_match('/^\s*\d+\s+\d+\s+(\d+)\s+\S+/', $content, $matches)) {
            return (int) $matches[1];
        }

        return null;
    }

    /**
     * Verify every field that makes a Minecraft SRV record point to the right
     * service and port. Dynu v2 returns nodeName, host and port for SRV records.
     */
    private function dynuSrvRecordMatches(array $record, string $nodeName, string $target, int $port): bool
    {
        $type = strtoupper((string) ($record['recordType'] ?? $record['record_type'] ?? $record['type'] ?? ''));
        $recordNode = strtolower(trim((string) ($record['nodeName'] ?? $record['node_name'] ?? ''), '.'));
        $savedTarget = strtolower(rtrim(trim((string) ($record['host'] ?? $record['target'] ?? '')), '.'));

        return $type === 'SRV'
            && $recordNode === $nodeName
            && $savedTarget === $target
            && $this->dynuSrvPort($record) === $port;
    }

    /**
     * Create a Dynu v2 SRV record or update the matching record in place.
     * Dynu v2 uses "host" for the target hostname and a separate integer
     * "port" field for the SRV port.
     */
    private function dynuEnsureSrvRecord(
        array $credentials,
        string $serviceId,
        string $nodeName,
        string $target,
        int $port,
        int $ttl
    ): array {
        abort_unless($port >= 1 && $port <= 65535, 422, 'The selected allocation port is invalid.');

        $nodeName = strtolower(trim($nodeName, '.'));
        $target = strtolower(rtrim(trim($target), '.'));
        $records = $this->dynuSrvRecords($credentials, $serviceId);
        $existing = null;

        foreach ($records as $record) {
            $recordNode = strtolower(trim((string) ($record['nodeName'] ?? $record['node_name'] ?? ''), '.'));
            if ($recordNode === $nodeName) {
                $existing = $record;
                break;
            }
        }

        $payload = [
            'nodeName' => $nodeName,
            'ttl' => $ttl,
            'state' => true,
            'host' => $target,
            'priority' => 0,
            'weight' => 0,
            'port' => (int) $port,
        ];

        $recordId = $existing['id'] ?? $existing['recordId'] ?? $existing['record_id'] ?? null;
        if ($recordId !== null && $recordId !== '') {
            // Dynu v2 update endpoint: POST /dns/{id}/record/{dnsRecordId}
            $result = $this->dynu(
                $credentials,
                'POST',
                '/dns/' . rawurlencode($serviceId) . '/record/' . rawurlencode((string) $recordId),
                $payload
            );
        } else {
            // Dynu v2 create endpoint: POST /dns/{id}/record
            $result = $this->dynu(
                $credentials,
                'POST',
                '/dns/' . rawurlencode($serviceId) . '/record',
                array_merge(['recordType' => 'SRV'], $payload)
            );
        }

        $candidates = [];
        if (is_array($result)) {
            $candidates[] = $result;
            foreach (['record', 'data', 'result'] as $key) {
                if (isset($result[$key]) && is_array($result[$key])) {
                    $candidates[] = $result[$key];
                }
            }
        }

        $verified = null;
        foreach (array_merge($candidates, $this->dynuSrvRecords($credentials, $serviceId)) as $record) {
            if (!is_array($record)) continue;

            if ($this->dynuSrvRecordMatches($record, $nodeName, $target, $port)) {
                $verified = $record;
                break;
            }
        }

        // If the response returned a record ID but the list did not include
        // the changed record yet, query the individual Dynu record endpoint.
        $recordId = $verified['id'] ?? $verified['recordId'] ?? $verified['record_id'] ?? $recordId;
        if (!$verified && $recordId) {
            $single = $this->dynu(
                $credentials,
                'GET',
                '/dns/' . rawurlencode($serviceId) . '/record/' . rawurlencode((string) $recordId)
            );
            if (is_array($single)
                && $this->dynuSrvRecordMatches($single, $nodeName, $target, $port)) {
                $verified = $single;
            }
        }

        if (!$verified) {
            throw new \RuntimeException(
                'Dynu did not save the SRV record with target ' . $target . ' and port ' . $port
                . '. The API did not return those exact saved values, so this hostname was not marked ready.'
            );
        }

        return [
            'id' => $verified['id'] ?? $verified['recordId'] ?? $verified['record_id'] ?? $recordId,
            'node_name' => $nodeName,
            'target' => $target,
            'port' => $port,
        ];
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
            if ($provider === 'dynu' || $provider === 'cloudns') {
                // providerZones performs the provider request and normalisation.
                return response()->json(['zones' => $this->providerZones($provider)]);
            }
            return response()->json(['message' => 'Unknown DNS provider.'], 422);
        } catch (\Throwable $e) { report($e); return response()->json(['message' => $e->getMessage()], 502); }
    }

    private function cloudnsMasterBases(): array
    {
        $credentials = $this->credentials('cloudns');
        $bases = [];

        foreach ($this->providerZones('cloudns') as $zone) {
            try {
                // Zone info explicitly identifies master/slave and whether a zone
                // is itself a Cloud Domain (child). Never offer a cloud child as
                // another parent, which would create nested Cloud Domains.
                $info = $this->cloudns($credentials, 'get-zone-info', [
                    'domain-name' => $zone['name'],
                ]);

                $payloads = [$info];
                foreach (['info', 'zone', 'data', 'result'] as $key) {
                    if (isset($info[$key]) && is_array($info[$key])) {
                        $payloads[] = $info[$key];
                    }
                }

                $zoneType = '';
                $masterFlag = null;
                $cloudFlag = null;
                $masterZone = '';

                foreach ($payloads as $payload) {
                    foreach (['type', 'zone-type', 'zone_type', 'zoneType', 'zone_type_name'] as $key) {
                        if (isset($payload[$key]) && is_scalar($payload[$key])) {
                            $zoneType = strtolower(trim((string) $payload[$key]));
                            break 2;
                        }
                    }
                }

                foreach ($payloads as $payload) {
                    foreach (['is-master', 'is_master', 'isMaster', 'master'] as $key) {
                        if (array_key_exists($key, $payload) && is_scalar($payload[$key])) {
                            $value = strtolower(trim((string) $payload[$key]));
                            if (in_array($value, ['1', 'true', 'yes', 'on', 'master'], true)) $masterFlag = true;
                            elseif (in_array($value, ['0', 'false', 'no', 'off', 'slave'], true)) $masterFlag = false;
                            break 2;
                        }
                    }
                }

                foreach ($payloads as $payload) {
                    foreach (['is-cloud-domain', 'is_cloud_domain', 'isCloudDomain', 'cloud-domain', 'cloud_domain', 'cloudDomain', 'is-cloud', 'is_cloud'] as $key) {
                        if (array_key_exists($key, $payload) && is_scalar($payload[$key])) {
                            $value = strtolower(trim((string) $payload[$key]));
                            if (in_array($value, ['1', 'true', 'yes', 'on', 'cloud'], true)) $cloudFlag = true;
                            elseif (in_array($value, ['0', 'false', 'no', 'off'], true)) $cloudFlag = false;
                            break 2;
                        }
                    }
                }

                foreach ($payloads as $payload) {
                    foreach (['master-domain', 'master_domain', 'masterDomain', 'master-zone', 'master_zone', 'masterZone', 'cloud-master'] as $key) {
                        if (isset($payload[$key]) && is_scalar($payload[$key])) {
                            $masterZone = strtolower(rtrim(trim((string) $payload[$key]), '.'));
                            break 2;
                        }
                    }
                }

                if ($cloudFlag === true) continue;
                if ($masterZone !== '' && $masterZone !== strtolower($zone['name'])) continue;
                if ($masterFlag === false) continue;
                if ($zoneType !== '' && !str_contains($zoneType, 'master')) continue;

                // Fail closed: the zone-info API must positively identify a
                // master zone; unknown response shapes must not appear as parents.
                if ($masterFlag !== true && !str_contains($zoneType, 'master')) continue;

                $bases[] = $zone;
            } catch (\Throwable $e) {
                // One uninspectable zone must not prevent the rest from loading.
                report($e);
            }
        }

        return $bases;
    }

    /**
     * Return domains users can register beneath: Dynu's membership-filtered
     * suffixes, or the account's ClouDNS master zones.
     */
    private function providerBases(string $provider): array
    {
        if ($provider === 'dynu') {
            $data = $this->dynu($this->credentials('dynu'), 'GET', '/dns/toplevel');
            $items = $data['topLevels'] ?? $data['top_levels'] ?? $data['topLevelDomains'] ?? $data['top-level-domains'] ?? $data['toplevels'] ?? $data['toplevel'] ?? $data['domains'] ?? $data['data'] ?? $data;
            if (is_array($items) && isset($items['data']) && is_array($items['data'])) $items = $items['data'];
            if (is_array($items) && isset($items['topLevels']) && is_array($items['topLevels'])) $items = $items['topLevels'];
        } elseif ($provider === 'cloudns') {
            return $this->cloudnsMasterBases();
        } else {
            throw new \InvalidArgumentException('Unknown DNS provider.');
        }

        if (!is_array($items)) return [];
        if (!array_is_list($items)) $items = array_values($items);

        $bases = [];
        foreach ($items as $item) {
            if (is_string($item)) {
                $name = $item;
                $id = $item;
            } elseif (is_array($item)) {
                $name = (string) ($item['name'] ?? $item['domain'] ?? $item['domainName'] ?? $item['domain_name'] ?? $item['topLevelDomain'] ?? $item['tld'] ?? $item['suffix'] ?? $item['value'] ?? '');
                $id = (string) ($item['id'] ?? $item['zoneId'] ?? $item['zone_id'] ?? $item['domainId'] ?? $item['domain-id'] ?? $item['dnsId'] ?? $name);
            } else {
                continue;
            }

            $name = strtolower(trim(trim($name), '.'));
            if ($name === '' || strlen($name) > 253
                || !preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $name)) {
                continue;
            }
            $bases[$name] = ['id' => $id ?: $name, 'name' => $name];
        }

        return array_values($bases);
    }

    public function bases(Request $request)
    {
        $this->admin($request);
        $provider = $request->query('provider', 'dynu');
        abort_unless(in_array($provider, ['dynu', 'cloudns'], true), 422, 'Unknown DNS provider.');

        try {
            return response()->json(['bases' => $this->providerBases($provider)]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function records(Request $request)
    {
        $this->admin($request);
        $data = $request->validate(['provider'=>'required|in:dynu,cloudns','zone'=>'required|string|max:253','zone_id'=>'nullable|string|max:80']);
        try {
            $id = $data['provider'] === 'dynu'
                ? ($data['zone_id'] ?: $data['zone'])
                : $data['zone'];
            return response()->json([
                'records' => $this->providerRecords($data['provider'], $id, $data['zone']),
            ]);
        } catch (\Throwable $e) { report($e); return response()->json(['message'=>$e->getMessage()], 502); }
    }

    public function createRecord(Request $request)
    {
        $this->admin($request);
        $data = $request->validate([
            'provider'=>'required|in:dynu,cloudns','zone'=>'required|string|max:253','zone_id'=>'nullable|string|max:80',
            'host'=>'required|string|max:253','type'=>'required|in:A,AAAA,CNAME,TXT,MX,SRV','value'=>'required|string|max:2000',
            'ttl'=>'nullable|integer|min:30|max:2592000',
            'priority'=>'required_if:type,SRV|nullable|integer|min:0|max:65535',
            'weight'=>'required_if:type,SRV|nullable|integer|min:0|max:65535',
            'port'=>'required_if:type,SRV|nullable|integer|min:1|max:65535',
        ]);
        if (!preg_match('/^(?:@|\\*|[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*)$/', $data['host'])) return response()->json(['message'=>'Invalid host name.'], 422);
        try {
            if ($data['provider'] === 'dynu') {
                $id = $data['zone_id'] ?: $data['zone'];
                $body = ['domainName'=>$data['zone'],'nodeName'=>$data['host']==='@'?'':$data['host'],'recordType'=>$data['type'],'ttl'=>$data['ttl'] ?? 30,'state'=>true];
                if ($data['type']==='A') $body['ipv4Address']=$data['value'];
                elseif ($data['type']==='AAAA') $body['ipv6Address']=$data['value'];
                elseif (in_array($data['type'], ['CNAME', 'MX'], true)) {
                    $body['host'] = rtrim($data['value'], '.');
                    if ($data['type'] === 'MX' && isset($data['priority'])) $body['priority'] = (int) $data['priority'];
                } elseif ($data['type']==='TXT') $body['textData']=$data['value'];
                elseif ($data['type']==='SRV') {
                    $body['host'] = rtrim($data['value'], '.');
                    $body['priority'] = (int) $data['priority'];
                    $body['weight'] = (int) $data['weight'];
                    $body['port'] = (int) $data['port'];
                }
                $result=$this->dynu($this->credentials('dynu'),'POST','/dns/'.rawurlencode($id).'/record',$body);
            } else {
                [$result] = $this->cloudnsAddRecord($this->credentials('cloudns'), [
                    'domain-name'=>$data['zone'],'host'=>$data['host'],'type'=>$data['type'],'record'=>$data['value'],
                    'priority'=>$data['priority'] ?? 0,
                    'weight'=>$data['weight'] ?? 0,
                    'port'=>$data['port'] ?? 0,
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

    /**
     * Subusers can view Networking information, but only the server owner or
     * a panel administrator may mutate DNS and managed hostname settings.
     * Pterodactyl's generic subuser relationship alone is not a DNS permission.
     */
    private function assertNetworkManager(Request $request, Server $server): void
    {
        $user = $request->user();
        abort_unless(
            $user && ($user->root_admin || (int) $server->owner_id === (int) $user->id),
            403,
            'Only the server owner or a panel administrator can change networking settings.'
        );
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

        // Dynu v2 returns DNS records in "dnsRecords", not "records".
        // Keep the other envelopes for ClouDNS and older provider responses.
        $items = $provider === 'dynu'
            ? ($data['dnsRecords'] ?? $data['records'] ?? $data['data'] ?? $data)
            : ($data['records'] ?? $data['data'] ?? $data);

        foreach (['dnsRecords', 'records', 'data'] as $key) {
            if (is_array($items) && isset($items[$key]) && is_array($items[$key])) {
                $items = $items[$key];
                break;
            }
        }

        if (!is_array($items)) return [];
        if (!array_is_list($items)) {
            if (isset($items['recordType']) || isset($items['record_type']) || isset($items['type'])) {
                $items = [$items];
            } else {
                $items = array_values($items);
            }
        }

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

    private function publicServerIp(Server $server, Allocation $allocation): string
    {
        $allocationIp = trim((string) $allocation->ip);
        $publicFlags = FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE;
        if (filter_var($allocationIp, FILTER_VALIDATE_IP, $publicFlags) !== false) {
            return $allocationIp;
        }

        // Pterodactyl often allocates a private node IP. Resolve the node FQDN
        // instead of publishing an unroutable private address in public DNS.
        $nodeHost = trim((string) ($server->node->fqdn ?? ''));
        if ($nodeHost !== '' && filter_var($nodeHost, FILTER_VALIDATE_IP, $publicFlags) !== false) {
            return $nodeHost;
        }
        if ($nodeHost !== '') {
            $answers = @dns_get_record($nodeHost, DNS_A | DNS_AAAA);
            if (is_array($answers)) {
                foreach ($answers as $answer) {
                    $candidate = $answer['ip'] ?? $answer['ipv6'] ?? '';
                    if ($candidate !== '' && filter_var($candidate, FILTER_VALIDATE_IP, $publicFlags) !== false) {
                        return $candidate;
                    }
                }
            }
            $resolved = gethostbyname($nodeHost);
            if ($resolved !== $nodeHost && filter_var($resolved, FILTER_VALIDATE_IP, $publicFlags) !== false) {
                return $resolved;
            }
        }

        throw new \RuntimeException('The selected allocation uses a private IP and the node hostname did not resolve to a public IP. Set the node FQDN to your public DNS name, or use a public allocation IP.');
    }

    public function networkBases(Request $request)
    {
        $provider = $request->query('provider', 'dynu');
        abort_unless($provider === 'dynu', 422, 'Only Dynu subdomain registration is enabled.');

        try {
            $config = $this->readConfig();
            $allowed = array_map('strtolower', $config['allowed_bases']['dynu'] ?? []);
            if (empty($allowed)) {
                return response()->json(['bases' => [], 'message' => 'No domain suffixes or ClouDNS master zones have been enabled by the panel administrator yet.']);
            }

            $bases = array_values(array_filter(
                $this->providerBases($provider),
                static fn ($base) => in_array($base['name'], $allowed, true)
            ));
            return response()->json(['bases' => $bases]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function networkSubdomains(Request $request)
    {
        $data = $request->validate(['server' => 'required|string|max:64']);
        $server = $this->networkServer($request, $data['server']);
        $domains = $this->readConfig()['server_subdomains'][$server->uuid] ?? [];

        return response()->json([
            'subdomains' => array_values(array_map(static function ($domain, $key) {
                return [
                    'key' => $key,
                    'provider' => $domain['provider'],
                    'base' => $domain['base'],
                    'fqdn' => $domain['fqdn'],
                    'ip' => $domain['ip'],
                    'port' => $domain['port'],
                    'srv_host' => $domain['srv_host'],
                    'srv_verified_port' => $domain['srv_verified_port'] ?? null,
                ];
            }, $domains, array_keys($domains))),
        ]);
    }

    public function createNetworkSubdomain(Request $request)
    {
        $data = $request->validate([
            'server' => 'required|string|max:64',
            'provider' => 'required|in:dynu',
            'base' => 'required|string|max:253',
            'name' => 'required|string|max:63',
            'allocation_id' => 'required|integer|min:1',
            'srv_host' => ['required', 'string', 'max:80', 'regex:/^_[A-Za-z0-9-]{1,62}\._(?:tcp|udp)$/i'],
        ]);

        $server = $this->networkServer($request, $data['server']);
        $this->assertNetworkManager($request, $server);
        $provider = $data['provider'];
        $base = strtolower(trim($data['base'], ". \t\n\r\0\x0B"));
        $name = strtolower(trim($data['name']));
        $srvHost = strtolower(trim($data['srv_host']));

        abort_unless(preg_match('/^[a-z0-9](?:[a-z0-9-]{0,17}[a-z0-9])?$/', $name), 422, 'Enter one Dynu hostname label of 1–19 letters, numbers or hyphens.');
        abort_unless(preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $base), 422, 'Invalid provider domain suffix or master zone.');

        $config = $this->readConfig();
        $allowed = array_map('strtolower', $config['allowed_bases'][$provider] ?? []);
        abort_unless(in_array($base, $allowed, true), 403, 'That provider suffix or master domain is not enabled by the panel administrator.');

        try {
            $availableBase = collect($this->providerBases($provider))->firstWhere('name', $base);
            if (!$availableBase) {
                return response()->json(['message' => 'That suffix/master domain is no longer available in the connected provider account. Refresh the domain list.'], 422);
            }

            $allocation = Allocation::query()
                ->where('id', (int) $data['allocation_id'])
                ->where('server_id', $server->id)
                ->first();
            abort_unless($allocation, 422, 'The selected allocation is not assigned to this server.');

            $ip = $this->publicServerIp($server, $allocation);
            $ipType = filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false ? 'AAAA' : 'A';
            $fqdn = $name . '.' . $base;
            if (strlen($fqdn) > 253) {
                return response()->json(['message' => 'The new hostname is too long. Choose a shorter name or suffix.'], 422);
            }

            foreach (($config['server_subdomains'] ?? []) as $domains) {
                foreach ($domains as $existing) {
                    if (($existing['provider'] ?? '') === $provider && strtolower($existing['fqdn'] ?? '') === $fqdn) {
                        return response()->json(['message' => 'That provider hostname is already managed by this panel. Choose another name.'], 409);
                    }
                }
            }

            $ttl = 30;
            $remoteId = null;
            $cleanupProvider = null;
            $cleanupFqdn = null;

            try {
                if ($provider === 'dynu') {
                    $credentials = $this->credentials('dynu');
                    $createBody = ['name' => $fqdn, 'ttl' => $ttl, 'ipv4' => $ipType === 'A', 'ipv6' => $ipType === 'AAAA'];
                    if ($ipType === 'A') $createBody['ipv4Address'] = $ip;
                    else $createBody['ipv6Address'] = $ip;

                    $created = $this->dynu($credentials, 'POST', '/dns', $createBody);
                    foreach (['id', 'dnsId', 'dns_id', 'serviceId', 'service_id'] as $field) {
                        if (!empty($created[$field])) { $remoteId = (string) $created[$field]; break; }
                    }
                    foreach (['data', 'domain', 'dns', 'result'] as $nested) {
                        if (!$remoteId && isset($created[$nested]) && is_array($created[$nested])) {
                            foreach (['id', 'dnsId', 'dns_id', 'serviceId', 'service_id'] as $field) {
                                if (!empty($created[$nested][$field])) { $remoteId = (string) $created[$nested][$field]; break 2; }
                            }
                        }
                    }
                    if (!$remoteId) {
                        $createdServices = collect($this->providerZones('dynu'));
                        $match = $createdServices->firstWhere('name', $fqdn);
                        $remoteId = is_array($match) ? (string) ($match['id'] ?? '') : '';
                    }
                    if ($remoteId === '') {
                        throw new \RuntimeException('Dynu created the hostname but did not return its DNS service ID, so the SRV record cannot be safely attached.');
                    }

                    $cleanupProvider = 'dynu';
                    $cleanupFqdn = $fqdn;
                    $srvRecord = $this->dynuEnsureSrvRecord(
                        $credentials,
                        $remoteId,
                        $srvHost,
                        $fqdn,
                        (int) $allocation->port,
                        $ttl
                    );
                } else {
                    $credentials = $this->credentials('cloudns');
                    $this->cloudns($credentials, 'add-cloud-domain', [
                        'domain-name' => $base,
                        'cloud-domain-name' => $fqdn,
                    ]);
                    $cleanupProvider = 'cloudns';
                    $cleanupFqdn = $fqdn;

                    [$rootResult, $ttl] = $this->cloudnsAddRecord($credentials, [
                        'domain-name' => $fqdn,
                        'host' => '@',
                        'type' => $ipType,
                        'record' => $ip,
                    ], $ttl);
                    [$srvResult, $ttl] = $this->cloudnsAddRecord($credentials, [
                        'domain-name' => $fqdn,
                        'host' => $srvHost,
                        'type' => 'SRV',
                        'record' => $fqdn,
                        'priority' => 0,
                        'weight' => 5,
                        'port' => (int) $allocation->port,
                    ], $ttl);
                }
            } catch (\Throwable $providerError) {
                if ($cleanupProvider === 'dynu' && $remoteId) {
                    try { $this->dynu($this->credentials('dynu'), 'DELETE', '/dns/' . rawurlencode($remoteId)); }
                    catch (\Throwable $cleanupError) { report($cleanupError); }
                } elseif ($cleanupProvider === 'cloudns' && $cleanupFqdn) {
                    try { $this->cloudns($this->credentials('cloudns'), 'delete-cloud-domain', ['domain-name' => $cleanupFqdn]); }
                    catch (\Throwable $cleanupError) { report($cleanupError); }
                }
                throw $providerError;
            }

            // Refresh the allocation immediately before changing its alias so
            // an administrator's intervening edit is retained as the restore value.
            $aliasAllocation = Allocation::query()
                ->where('id', $allocation->id)
                ->where('server_id', $server->id)
                ->firstOrFail();
            $previousIpAlias = $aliasAllocation->ip_alias;

            try {
                $aliasAllocation->forceFill(['ip_alias' => $fqdn])->save();

                $key = substr(hash('sha256', $server->uuid . '|' . $provider . '|' . $fqdn), 0, 32);
                $config['server_subdomains'][$server->uuid][$key] = [
                    'owner_id' => $server->owner_id,
                    'server_uuid' => $server->uuid,
                    'provider' => $provider,
                    'base' => $base,
                    'fqdn' => $fqdn,
                    'remote_id' => $remoteId,
                    'ip' => $ip,
                    'ip_type' => $ipType,
                    'port' => (int) $aliasAllocation->port,
                    'allocation_id' => (int) $aliasAllocation->id,
                    'previous_ip_alias' => $previousIpAlias,
                    'srv_host' => $srvHost,
                    'srv_record_id' => $srvRecord['id'] ?? null,
                    'srv_verified_port' => $srvRecord['port'],
                    'ttl' => $ttl,
                ];
                $this->writeConfig($config);
            } catch (\Throwable $persistError) {
                try {
                    $freshAllocation = Allocation::query()
                        ->where('id', $allocation->id)
                        ->where('server_id', $server->id)
                        ->first();
                    if ($freshAllocation && strcasecmp((string) $freshAllocation->ip_alias, $fqdn) === 0) {
                        $freshAllocation->forceFill(['ip_alias' => $previousIpAlias])->save();
                    }
                } catch (\Throwable $aliasRollbackError) {
                    report($aliasRollbackError);
                }

                if ($remoteId) {
                    try {
                        $this->dynu($this->credentials('dynu'), 'DELETE', '/dns/' . rawurlencode($remoteId));
                    } catch (\Throwable $providerRollbackError) {
                        report($providerRollbackError);
                    }
                }

                throw $persistError;
            }

            return response()->json([
                'success' => true,
                'fqdn' => $fqdn,
                'provider' => $provider,
                'ip' => $ip,
                'port' => (int) $aliasAllocation->port,
                'srv_host' => $srvHost,
                'srv_port' => $srvRecord['port'],
                'srv_target' => $srvRecord['target'],
                'alias_updated' => true,
                'ttl' => $ttl,
            ], 201);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function repairNetworkSubdomainSrv(Request $request, string $subdomainKey)
    {
        $data = $request->validate([
            'server' => 'required|string|max:64',
            'srv_host' => ['nullable', 'string', 'max:80', 'regex:/^_[A-Za-z0-9-]{1,62}\\._(?:tcp|udp)$/i'],
        ]);
        $server = $this->networkServer($request, $data['server']);
        $this->assertNetworkManager($request, $server);
        $config = $this->readConfig();
        $domain = $config['server_subdomains'][$server->uuid][$subdomainKey] ?? null;

        abort_unless($domain && (int) ($domain['owner_id'] ?? 0) === (int) $server->owner_id, 404, 'Managed Dynu subdomain not found.');
        abort_unless(($domain['provider'] ?? '') === 'dynu' && !empty($domain['remote_id']), 409, 'This is not a managed Dynu DNS service.');

        try {
            $allocation = Allocation::query()
                ->where('id', (int) ($domain['allocation_id'] ?? 0))
                ->where('server_id', $server->id)
                ->first();

            abort_unless($allocation, 422, 'The original allocation is no longer attached to this server.');

            $credentials = $this->credentials('dynu');
            $previousSrvHost = strtolower((string) ($domain['srv_host'] ?? ''));
            $srvHost = strtolower(trim((string) ($data['srv_host'] ?? ($domain['srv_host'] ?? '_minecraft._tcp')), '.'));
            $verified = $this->dynuEnsureSrvRecord(
                $credentials,
                (string) $domain['remote_id'],
                $srvHost,
                (string) $domain['fqdn'],
                (int) $allocation->port,
                (int) ($domain['ttl'] ?? 30)
            );

            // Replace the obsolete protocol record only after the new record is confirmed.
            if ($previousSrvHost !== '' && $previousSrvHost !== $srvHost) {
                foreach ($this->dynuSrvRecords($credentials, (string) $domain['remote_id']) as $oldRecord) {
                    $oldNode = strtolower(trim((string) ($oldRecord['nodeName'] ?? $oldRecord['node_name'] ?? ''), '.'));
                    $oldId = $oldRecord['id'] ?? $oldRecord['recordId'] ?? $oldRecord['record_id'] ?? null;
                    if ($oldNode === $previousSrvHost && $oldId) {
                        $this->dynu($credentials, 'DELETE', '/dns/' . rawurlencode((string) $domain['remote_id']) . '/record/' . rawurlencode((string) $oldId));
                    }
                }
            }
            $config['server_subdomains'][$server->uuid][$subdomainKey]['srv_host'] = $srvHost;
            $config['server_subdomains'][$server->uuid][$subdomainKey]['port'] = (int) $allocation->port;
            $config['server_subdomains'][$server->uuid][$subdomainKey]['srv_record_id'] = $verified['id'];
            $config['server_subdomains'][$server->uuid][$subdomainKey]['srv_verified_port'] = $verified['port'];
            $this->writeConfig($config);

            return response()->json([
                'success' => true,
                'fqdn' => $domain['fqdn'],
                'srv_hostname' => $verified['node_name'] . '.' . $domain['fqdn'],
                'target' => $verified['target'],
                'port' => $verified['port'],
            ]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function deleteNetworkSubdomain(Request $request, string $subdomainKey)
    {
        $data = $request->validate(['server' => 'required|string|max:64']);
        $server = $this->networkServer($request, $data['server']);
        $this->assertNetworkManager($request, $server);
        $config = $this->readConfig();
        $domain = $config['server_subdomains'][$server->uuid][$subdomainKey] ?? null;

        abort_unless($domain && (int) ($domain['owner_id'] ?? 0) === (int) $server->owner_id, 404, 'Managed subdomain not found.');

        try {
            abort_unless(($domain['provider'] ?? '') === 'dynu' && !empty($domain['remote_id']), 409, 'The Dynu service ID is missing; refusing to guess which provider hostname to delete.');

            // The user may have deleted this hostname directly in Dynu.
            // Treat provider 404/410 as already deleted, then still remove the
            // stale local entry and clear its allocation alias below.
            try {
                $this->dynu($this->credentials('dynu'), 'DELETE', '/dns/' . rawurlencode($domain['remote_id']));
            } catch (\Throwable $providerError) {
                $message = $providerError->getMessage();
                $alreadyGone = preg_match('/(?:HTTP\\s*|API error\\s*\\()(?:(?:404)|(?:410))\\b/i', $message)
                    || preg_match('/\\b(?:not found|does not exist|already deleted)\\b/i', $message);
                if (!$alreadyGone) {
                    throw $providerError;
                }
            }

            $allocationId = (int) ($domain['allocation_id'] ?? 0);
            unset($config['server_subdomains'][$server->uuid][$subdomainKey]);

            // Clear the IP Alias when the deleted hostname is still the alias.
            // If an administrator has changed it manually, preserve that value.
            $aliasCleared = false;
            if ($allocationId > 0) {
                $allocation = Allocation::query()
                    ->where('id', $allocationId)
                    ->where('server_id', $server->id)
                    ->first();

                if ($allocation && strcasecmp((string) $allocation->ip_alias, (string) $domain['fqdn']) === 0) {
                    $allocation->forceFill(['ip_alias' => null])->save();
                    $aliasCleared = true;
                }
            }

            if (empty($config['server_subdomains'][$server->uuid])) unset($config['server_subdomains'][$server->uuid]);
            $this->writeConfig($config);

            return response()->json(['success' => true, 'alias_cleared' => $aliasCleared]);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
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
        $this->assertNetworkManager($request, $server);
        $provider = $data['provider'];
        if ($data['type'] === 'SRV') {
            $assignedPort = Allocation::query()
                ->where('server_id', $server->id)
                ->where('port', (int) $data['port'])
                ->exists();
            abort_unless($assignedPort, 422, 'The SRV port must match an allocation assigned to this server. Select one of the ports shown by Pterodactyl.');
        }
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
                elseif (in_array($type, ['CNAME', 'SRV'], true)) {
                    // Dynu v2 uses "host" as the target for CNAME and SRV records.
                    $body['host'] = rtrim($data['value'], '.');
                    if ($type === 'SRV') {
                        $body['priority'] = (int) $data['priority'];
                        $body['weight'] = (int) $data['weight'];
                        $body['port'] = (int) $data['port'];
                    }
                } elseif ($type === 'TXT') $body['textData'] = $data['value'];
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
            $this->writeConfig($config);
            return response()->json(['success' => true, 'record' => [
                'key' => $key,
                'fqdn' => $host . '.' . $zone,
                'type' => $type,
                'value' => $data['value'],
                'ttl' => $ttl,
            ]], 201);
        } catch (\Throwable $e) {
            report($e);
            return response()->json(['message' => $e->getMessage()], 502);
        }
    }

    public function deleteNetworkRecord(Request $request, string $recordKey)
    {
        $data = $request->validate(['server' => 'required|string|max:64']);
        $server = $this->networkServer($request, $data['server']);
        $this->assertNetworkManager($request, $server);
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
