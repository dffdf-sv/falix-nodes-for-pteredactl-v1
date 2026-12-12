<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;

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
        File::ensureDirectoryExists(dirname($this->configPath()));
        file_put_contents($this->configPath(), Crypt::encryptString(json_encode($config, JSON_THROW_ON_ERROR)), LOCK_EX);
        @chmod($this->configPath(), 0600);
    }

    public function settings(Request $request)
    {
        $this->admin($request);
        $config = $this->readConfig();
        return response()->json([
            'dynu' => ['configured' => !empty($config['dynu']['api_key'])],
            'cloudns' => ['configured' => !empty($config['cloudns']['auth_id']) && !empty($config['cloudns']['auth_password'])],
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
        ]);
        $config = $this->readConfig();
        if (array_key_exists('dynu_api_key', $data) && $data['dynu_api_key'] !== null && $data['dynu_api_key'] !== '') $config['dynu']['api_key'] = $data['dynu_api_key'];
        if (!empty($data['cloudns_auth_id'])) $config['cloudns']['auth_id'] = $data['cloudns_auth_id'];
        if (!empty($data['cloudns_auth_type'])) $config['cloudns']['auth_type'] = $data['cloudns_auth_type'];
        if (!empty($data['cloudns_auth_password'])) $config['cloudns']['auth_password'] = $data['cloudns_auth_password'];
        $this->writeConfig($config);
        return response()->json(['success' => true, 'dynu_configured' => !empty($config['dynu']['api_key']), 'cloudns_configured' => !empty($config['cloudns']['auth_id']) && !empty($config['cloudns']['auth_password'])]);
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
                return response()->json(['zones' => $data['domains'] ?? $data]);
            }
            if ($provider === 'cloudns') {
                $data = $this->cloudns($this->credentials('cloudns'), 'list-zones', ['page' => 1, 'rows-per-page' => 100]);
                return response()->json(['zones' => $data]);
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
            'ttl'=>'nullable|integer|min:60|max:2592000','priority'=>'nullable|integer|min:0|max:65535',
        ]);
        if (!preg_match('/^(?:@|\\*|[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*)$/', $data['host'])) return response()->json(['message'=>'Invalid host name.'], 422);
        try {
            if ($data['provider'] === 'dynu') {
                $id = $data['zone_id'] ?: $data['zone'];
                $body = ['domain_name'=>$data['zone'],'node_name'=>$data['host']==='@'?'':$data['host'],'record_type'=>$data['type'],'ttl'=>$data['ttl'] ?? 1800,'state'=>true];
                if ($data['type']==='A') $body['ipv4_address']=$data['value'];
                elseif ($data['type']==='AAAA') $body['ipv6_address']=$data['value'];
                elseif ($data['type']==='CNAME') $body['hostname']=$data['value'];
                elseif ($data['type']==='TXT') $body['text']=$data['value'];
                else $body['text']=$data['value'];
                if (isset($data['priority'])) $body['priority']=$data['priority'];
                $result=$this->dynu($this->credentials('dynu'),'POST','/dns/'.rawurlencode($id).'/record',$body);
            } else {
                $result=$this->cloudns($this->credentials('cloudns'),'add-record',[
                    'domain-name'=>$data['zone'],'host'=>$data['host'],'type'=>$data['type'],'record'=>$data['value'],
                    'ttl'=>$data['ttl'] ?? 3600,'priority'=>$data['priority'] ?? 0,
                ]);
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
}
