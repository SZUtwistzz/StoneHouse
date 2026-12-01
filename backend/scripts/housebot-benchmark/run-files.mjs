import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { protocol } from './protocol.mjs';

export const readJson = path => JSON.parse(readFileSync(path,'utf8'));
export function publish(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(data,null,2) + '\n', {flag:'wx',mode:0o400,flush:true});
  try { linkSync(temp,path); } finally { unlinkSync(temp); }
}
export function checkout(path, clean = true) {
  const directory = realpathSync(resolve(path));
  const git = (...args) => execFileSync('git',['-C',directory,...args], {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  if (clean && git('status','--porcelain','--untracked-files=all','--','backend/src','backend/package.json','backend/package-lock.json')) {
    throw Error('DIRTY_PRODUCT_CHECKOUT');
  }
  if (realpathSync(git('rev-parse','--show-toplevel')) !== directory) throw Error('EXPECTED_CHECKOUT_ROOT');
  return {directory, commit:git('rev-parse','HEAD'), sourceTree:git('rev-parse','HEAD:backend/src'),
    lockfile:git('rev-parse','HEAD:backend/package-lock.json')};
}
export function checkedPrice(api) {
  const rates = api.prices.lookupDeepSeekPricing(protocol.model);
  if (rates?.peakInputPerMTok !== protocol.peakInputUsdPerMillion ||
      rates?.peakOutputPerMTok !== protocol.peakOutputUsdPerMillion || api.sdkVersion !== '1.7.0') throw Error('UNMATCHED_METER_OR_SDK');
  return {provider:'deepseek', requestedModel:protocol.model, endpoint:'https://api.deepseek.com',
    providerSnapshot:protocol.providerSnapshot, officialPricePage:'https://api-docs.deepseek.com/quick_start/pricing/',
    officialPriceCheckedOn:'2026-12-01', sdkVersion:api.sdkVersion, tariffVerifiedAt:api.prices.DEEPSEEK_PRICING_VERIFIED_AT, usdPerMillion:rates,
    rmbPerUsd:protocol.usdToRmb, admission:'peak rate on reported tokens; full reserve on missing usage'};
}
export function requireSameCheckout(got, wanted) {
  if (got.commit !== wanted.commit || got.sourceTree !== wanted.sourceTree || got.lockfile !== wanted.lockfile) {
    throw Error('CHECKOUT_CHANGED');
  }
}
export const receiptPath = (dir,id) => join(dir,id + '.json');
