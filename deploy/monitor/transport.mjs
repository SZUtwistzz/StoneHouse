import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns';
import { BlockList } from 'node:net';
import webpush from 'web-push';
import { validSubscription } from './monitor.mjs';
import { deliveryIdPattern, validAssistantTarget } from './assistant-relay.mjs';

const origin = 'https://stonehousedesk.cn';
const tunnel = 'http://127.0.0.1:5175/v1/ops/push/';
const reserved = new BlockList();
for (const [ip,mask] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4],
]) reserved.addSubnet(ip,mask);

// Bind the actual TLS socket to a checked public address. The original Apple/domain hostname is used for TLS SNI and verification.
function publicLookup(host,_options,callback) {
  lookup(host,{ family:4 },(error,address) => {
    if (error || reserved.check(address)) return callback(new Error('public address unavailable'));
    callback(null,address,4);
  });
}

export function boundedRequest(url,{ method='GET',headers={},body,maxBytes,sendBefore }) {
  return new Promise((resolve,reject) => {
    const secure = new URL(url).protocol === 'https:';
    const request = (secure ? https : http).request(url,{
      method,headers,agent:false,signal:AbortSignal.timeout(8000),
      ...(secure ? { family:4,lookup:publicLookup,rejectUnauthorized:true,minVersion:'TLSv1.2' } : {}),
    },response => {
      const parts = [];
      let size = 0;
      response.on('data',part => {
        size += part.length;
        if (size > maxBytes) {
          reject(new Error('response exceeds limit'));
          response.destroy();
          return;
        }
        parts.push(part);
      });
      response.on('error',reject);
      response.on('end',() => resolve({ status:response.statusCode, headers:response.headers, body:Buffer.concat(parts) }));
    });
    request.once('error',reject);
    if (sendBefore === undefined) request.end(body);
    else request.once('socket',socket => {
      // DNS or TLS can consume the last seconds of a lease. Check at the socket before
      // releasing any HTTP bytes, then keep reading a genuine Apple response in full.
      const submit = () => {
        if (Date.now() < sendBefore) request.end(body);
        else {
          resolve({ status:0,headers:{},body:Buffer.alloc(0) });
          request.destroy();
        }
      };
      if (secure ? socket.authorized : !socket.connecting) submit();
      else socket.once(secure ? 'secureConnect' : 'connect',submit);
    });
  });
}

function jsonSuccess(response) {
  if (response.status !== 200 || !/^application\/json\s*(?:;|$)/i.test(response.headers['content-type'] ?? ''))
    throw new Error('unexpected JSON response');
  return JSON.parse(response.body.toString('utf8'));
}

export function createPorts(identity,request=boundedRequest) {
  const jwt = new Map();
  const machineHeaders = { host:'localhost:5175', authorization:'Bearer '+identity.token };
  const machinePost = (path,body,maxBytes) => request(tunnel+path,{ method:'POST',
    headers:{ ...machineHeaders,'content-type':'application/json' },body:JSON.stringify(body),maxBytes });
  async function sendPush(sub,payload,topic,sendBefore,immediateOnly=false) {
    if (!validSubscription(sub)) throw new Error('invalid push destination');
    const audience = new URL(sub.endpoint).origin;
    let auth = jwt.get(audience);
    if (!auth || auth.renew <= Date.now()) {
      const headers = webpush.getVapidHeaders(audience,origin,identity.publicKey,identity.privateKey,'aes128gcm');
      auth = { headers,renew:Date.now()+3600000 };
      jwt.set(audience,auth);
    }
    // A daytime claim may reach Guangzhou late, and Apple can hold an offline
    // phone's payload. Neither should extend an ordinary notification into quiet hours.
    if (typeof immediateOnly !== 'boolean' || ((immediateOnly || sendBefore !== undefined) && !Number.isSafeInteger(sendBefore)))
      throw new Error('invalid push expiry');
    const remaining = sendBefore === undefined ? 3600_000 : sendBefore-Date.now();
    if (remaining <= 0) return { status:0 };
    const { headers,body } = webpush.generateRequestDetails(sub,JSON.stringify(payload),{
      TTL:immediateOnly ? 0 : Math.min(3600,Math.floor(remaining/1000)),urgency:'high',topic,headers:auth.headers,
    });
    const sentAt = Date.now();
    if (sendBefore !== undefined && sentAt >= sendBefore) return { status:0 };
    const response = await request(sub.endpoint,{ method:'POST',headers,body,maxBytes:4096,sendBefore });
    const receivedAt = Date.now();
    const raw = response.headers['retry-after'];
    const wait = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw)*1000 : Date.parse(raw)-Date.now();
    return {
      status:response.status,
      retryMs:Number.isFinite(wait) ? Math.max(0,Math.min(wait,86400000)) : 0,
      sentAt,
      receivedAt,
      serverDate:typeof response.headers?.date === 'string' ? response.headers.date : null,
      apnsId:typeof response.headers?.['apns-id'] === 'string' ? response.headers['apns-id'] : null,
    };
  }
  return {
    async probe() {
      try { return jsonSuccess(await request(origin+'/v1/health',{ maxBytes:4096 }))?.ok === true; }
      catch { return false; }
    },
    async snapshot(challenge) {
      return jsonSuccess(await request(tunnel+'devices',{
        headers:{ ...machineHeaders, 'x-monitor-challenge':challenge },maxBytes:100000,
      }));
    },
    async expired(id) {
      const response = await request(tunnel+'expired',{ method:'POST',headers:{ ...machineHeaders,'content-type':'application/json' },
        body:JSON.stringify({ id }), maxBytes:4096 });
      if (jsonSuccess(response)?.ok !== true) throw new Error('missing expiry acknowledgement');
    },
    async push(sub,type,topic) {
      if (!['outage','recovery'].includes(type)) throw new Error('invalid outage event');
      return sendPush(sub,{ type },topic);
    },
    async assistantClaim(challenge) {
      return jsonSuccess(await machinePost('assistant-claim',{ challenge,protocol:2 },100000));
    },
    async assistantReceipt(receipt) {
      if (jsonSuccess(await machinePost('assistant-receipt',receipt,4096))?.ok !== true)
        throw new Error('missing assistant receipt acknowledgement');
    },
    async assistantPush(job) {
      if (!deliveryIdPattern.test(job.id) || !validAssistantTarget(job)) throw new Error('invalid assistant notification');
      const target = job.target === 'housebot' ? {target:'housebot'} : {taskId:job.taskId};
      return sendPush(job.subscription,{ type:'assistant',id:job.id,...target,message:job.message },job.id,job.sendBefore,job.immediateOnly);
    },
  };
}
