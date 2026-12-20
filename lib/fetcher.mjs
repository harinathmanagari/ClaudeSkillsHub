/**
 * Downloads plugin sources into throwaway folders so the scanner can read them.
 * Archives are only extracted (by the system tar) and read — never executed.
 * Every download gets its own new, empty folder, removed after use.
 */
import { mkdir, rm, readdir, open } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const MAX_ARCHIVE_BYTES = 150 * 1024 * 1024;
const GRACE = 5_000; // keep an idle download briefly so sibling plugins from the same repo reuse it
const UA = 'skills-hub-local';

function tarBinary() {
  if (process.platform === 'win32') return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (process.platform === 'darwin') return '/usr/bin/tar';
  return 'tar';
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^[A-Za-z0-9_.\/-]{1,200}$/;
const NPM_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

export class Fetcher {
  constructor(tmpRoot) {
    this.tmpRoot = tmpRoot;
    this.cache = new Map(); // key -> { promise, dir, refs, idleSince }
    this.timer = setInterval(() => this.sweep(), 2_000);
    this.timer.unref?.();
  }

  /** Clears leftovers from earlier runs. */
  async reset() {
    await rm(this.tmpRoot, { recursive: true, force: true });
    await mkdir(this.tmpRoot, { recursive: true });
  }

  /** Deletes downloads nobody has used for GRACE ms (or all idle ones). */
  sweep(all = false) {
    const now = Date.now();
    for (const [key, e] of this.cache) {
      if (e.refs === 0 && (all || now - e.idleSince > GRACE)) {
        this.cache.delete(key);
        if (e.dir) rm(e.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  /** Runs fn(root) with the download for `key`, sharing it with concurrent users. */
  async use(key, make, fn) {
    let e = this.cache.get(key);
    if (!e) {
      e = { promise: null, dir: null, refs: 0, idleSince: 0 };
      const entry = e;
      e.promise = make(e).catch((err) => {
        this.cache.delete(key);
        if (entry.dir) rm(entry.dir, { recursive: true, force: true }).catch(() => {});
        throw err;
      });
      this.cache.set(key, e);
    }
    e.refs++;
    try {
      return await fn(await e.promise);
    } finally {
      e.refs--;
      if (e.refs === 0) e.idleSince = Date.now();
    }
  }

  async freshDir() {
    const dir = path.join(this.tmpRoot, randomBytes(8).toString('hex'));
    await mkdir(dir, { recursive: false });
    return dir;
  }

  async download(url, file) {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(180_000) });
    if (!res.ok) throw new Error(res.status === 404 ? 'source not found (it may be private or deleted)' : `download failed (${res.status})`);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_ARCHIVE_BYTES) throw new Error(`too large to check (${Math.round(declared / 1048576)} MB)`);
    const fh = await open(file, 'w');
    let total = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_ARCHIVE_BYTES) {
          await reader.cancel();
          throw new Error(`too large to check (over ${MAX_ARCHIVE_BYTES / 1048576} MB)`);
        }
        await fh.write(value);
      }
    } finally {
      await fh.close();
    }
  }

  extract(archive, into) {
    return new Promise((resolve, reject) => {
      // bsdtar refuses absolute paths and ".." entries by default.
      execFile(tarBinary(), ['-xzf', archive, '-C', into], { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => {
        if (err) reject(new Error(`couldn't unpack the download: ${String(stderr || err.message).trim().slice(0, 200)}`));
        else resolve();
      });
    });
  }

  async unpackFrom(url, entry) {
    const dir = await this.freshDir();
    entry.dir = dir;
    const archive = path.join(dir, 'source.tgz');
    const out = path.join(dir, 'tree');
    await mkdir(out);
    await this.download(url, archive);
    await this.extract(archive, out);
    await rm(archive, { force: true });
    const top = (await readdir(out, { withFileTypes: true })).filter((e) => e.isDirectory());
    if (top.length !== 1) throw new Error('unexpected archive layout');
    return path.join(out, top[0].name);
  }

  /** Runs fn(root) on a GitHub repository extracted at a commit, tag or branch. */
  withRepo(repo, ref, fn) {
    ref = ref || 'HEAD';
    if (!REPO_RE.test(repo)) return Promise.reject(new Error('not a GitHub repository name'));
    if (!REF_RE.test(ref) || ref.includes('..')) return Promise.reject(new Error('not a valid git ref'));
    const key = `gh:${repo.toLowerCase()}@${ref}`;
    return this.use(key, (entry) => this.unpackFrom(`https://codeload.github.com/${repo}/tar.gz/${encodeURI(ref)}`, entry), fn);
  }

  /** Runs fn(root) on an extracted npm package. */
  withNpm(name, version, fn) {
    version = version || 'latest';
    if (!NPM_RE.test(name)) return Promise.reject(new Error('not a valid npm package name'));
    const key = `npm:${name}@${version}`;
    return this.use(key, async (entry) => {
      const res = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, { headers: { 'User-Agent': UA, Accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`npm lookup failed (${res.status})`);
      const meta = await res.json();
      const v = meta['dist-tags']?.[version] || version;
      const tarball = meta.versions?.[v]?.dist?.tarball;
      if (!tarball || !/^https:\/\/registry\.npmjs\.org\//.test(tarball)) throw new Error(`npm version ${v} not found`);
      return this.unpackFrom(tarball, entry);
    }, fn);
  }
}

/** Joins a sub-path onto a root, refusing anything that escapes it. */
export function inside(root, sub) {
  const target = path.resolve(root, sub || '.');
  const base = path.resolve(root);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('path escapes the source folder');
  return target;
}
