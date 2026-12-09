import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LIMITS, SocialStore } from './social.js';

/** @param {string} prefix */
async function makeTmp(prefix) {
  return mkdtemp(path.join(os.tmpdir(), `veri-social-${prefix}-`));
}

// Minimal 1x1 PNG header bytes (valid file on disk for listImages)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);

test('empty store, validation limits, trimming, and handle uniqueness incl. upper case', async () => {
  const dir = await makeTmp('limits');
  try {
    const store = new SocialStore(dir);
    const init = await store.getState();
    assert.equal(init.me, null);
    assert.deepEqual(init.profiles, []);
    assert.equal(init.recovered, false);

    // No profile yet -> SOCIAL_NO_PROFILE
    await assert.rejects(() => store.createProject({ title: 'P', modality: 'image-2d' }), /SOCIAL_NO_PROFILE/);
    await assert.rejects(() => store.updateProfile({ handle: 'abc', name: 'A' }), /SOCIAL_NO_PROFILE/);

    // Invalid handles
    await assert.rejects(() => store.createProfile({ handle: 'ab', name: 'A' }), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(() => store.createProfile({ handle: 'a'.repeat(31), name: 'A' }), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(() => store.createProfile({ handle: 'bad handle!', name: 'A' }), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(() => store.createProfile({ handle: 'ok_handle', name: '   ' }), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'x'.repeat(LIMITS.NAME_MAX + 1) }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'A', headline: 'h'.repeat(LIMITS.HEADLINE_MAX + 1) }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'A', bio: 'b'.repeat(LIMITS.BIO_MAX + 1) }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () =>
        store.createProfile({
          handle: 'ok_handle',
          name: 'A',
          skills: Array.from({ length: LIMITS.SKILLS_MAX + 1 }, (_, i) => `s${i}`),
        }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'A', skills: ['x'.repeat(LIMITS.SKILL_MAX + 1)] }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'A', links: { website: 'javascript:alert(1)' } }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProfile({ handle: 'ok_handle', name: 'A', links: { github: 'ftp://example.com' } }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () =>
        store.createProfile({
          handle: 'ok_handle',
          name: 'A',
          links: { website: `https://example.com/${'a'.repeat(LIMITS.LINK_MAX)}` },
        }),
      /SOCIAL_INVALID_INPUT/,
    );

    // Valid profile with trimming, mixed-case handle normalized, skill dedupe case-insensitively
    const ada = await store.createProfile({
      handle: '  Ada_01  ',
      name: '  Ada Lovelace  ',
      headline: '  Vision engineer ',
      bio: '  Labeling datasets ',
      skills: ['YOLO', 'yolo', '  PyTorch ', 'PYTORCH'],
      links: { github: ' https://github.com/ada ', website: '' },
    });
    assert.equal(ada.handle, 'ada_01');
    assert.equal(ada.name, 'Ada Lovelace');
    assert.equal(ada.headline, 'Vision engineer');
    assert.equal(ada.bio, 'Labeling datasets');
    assert.deepEqual(ada.skills, ['YOLO', 'PyTorch']);
    assert.deepEqual(ada.links, { github: 'https://github.com/ada' });

    // Case-insensitive handle uniqueness (including upper case)
    await assert.rejects(() => store.createProfile({ handle: 'ADA_01', name: 'Other' }), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(() => store.createProfile({ handle: 'Ada_01', name: 'Other' }), /SOCIAL_INVALID_INPUT/);

    // Project limits and modality validation
    await assert.rejects(
      () => store.createProject({ title: '  ', modality: 'image-2d' }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProject({ title: 't'.repeat(LIMITS.TITLE_MAX + 1), modality: 'image-2d' }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProject({ title: 'P', description: 'd'.repeat(LIMITS.DESCRIPTION_MAX + 1), modality: 'image-2d' }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProject({ title: 'P', modality: /** @type {any} */ ('quantum-9d') }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () =>
        store.createProject({
          title: 'P',
          modality: 'image-2d',
          tags: Array.from({ length: LIMITS.TAGS_MAX + 1 }, (_, i) => `t${i}`),
        }),
      /SOCIAL_INVALID_INPUT/,
    );
    await assert.rejects(
      () => store.createProject({ title: 'P', modality: 'image-2d', tags: ['t'.repeat(LIMITS.TAG_MAX + 1)] }),
      /SOCIAL_INVALID_INPUT/,
    );

    const p = await store.createProject({
      title: '  Road Signs  ',
      description: '  Boxes  ',
      modality: 'image-2d',
      tags: ['Traffic', 'traffic', '  2D '],
    });
    assert.equal(p.title, 'Road Signs');
    assert.equal(p.description, 'Boxes');
    assert.deepEqual(p.tags, ['Traffic', '2D']);

    // Comment limits
    await assert.rejects(() => store.addComment(p.id, '   '), /SOCIAL_INVALID_INPUT/);
    await assert.rejects(() => store.addComment(p.id, 'c'.repeat(LIMITS.COMMENT_MAX + 1)), /SOCIAL_INVALID_INPUT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ownership rules, like toggle twice, comment delete permissions, and profile delete cascade', async () => {
  const dir = await makeTmp('ownership');
  try {
    const store = new SocialStore(dir);
    const alice = await store.createProfile({ handle: 'alice', name: 'Alice' });
    const proj = await store.createProject({ title: 'Alice Project', modality: 'audio' });

    // Fake media files to verify cascade best-effort cleanup
    await mkdir(store.mediaDir, { recursive: true });
    const avatarFile = '11111111-1111-4111-8111-111111111111.jpg';
    const coverFile = '22222222-2222-4222-8222-222222222222.jpg';
    await writeFile(path.join(store.mediaDir, avatarFile), 'jpg');
    await writeFile(path.join(store.mediaDir, coverFile), 'jpg');
    await store.setAvatar(avatarFile);
    await store.setCover(proj.id, coverFile);

    const bob = await store.createProfile({ handle: 'bob', name: 'Bob' });
    const carol = await store.createProfile({ handle: 'carol', name: 'Carol' });

    // Carol cannot edit/delete Alice's profile or project
    await assert.rejects(() => store.updateProfile({ id: alice.id, handle: 'alice', name: 'Hacked' }), /SOCIAL_FORBIDDEN/);
    await assert.rejects(() => store.deleteProfile(alice.id), /SOCIAL_FORBIDDEN/);
    await assert.rejects(() => store.updateProject(proj.id, { title: 'Hacked', modality: 'audio' }), /SOCIAL_FORBIDDEN/);
    await assert.rejects(() => store.deleteProject(proj.id), /SOCIAL_FORBIDDEN/);

    // Bob likes Alice's project twice (toggle on then off, then back on)
    await store.switchProfile(bob.id);
    const l1 = await store.toggleLike(proj.id);
    assert.deepEqual(l1, { liked: true, likeCount: 1 });
    const l2 = await store.toggleLike(proj.id);
    assert.deepEqual(l2, { liked: false, likeCount: 0 });
    const l3 = await store.toggleLike(proj.id);
    assert.deepEqual(l3, { liked: true, likeCount: 1 });

    // Bob comments twice on Alice's project
    const cBob1 = await store.addComment(proj.id, 'Nice audio set!');
    const cBob2 = await store.addComment(proj.id, 'Second note');
    assert.equal(cBob1.canDelete, true);

    // Carol cannot delete Bob's comment on Alice's project
    await store.switchProfile(carol.id);
    const listedForCarol = await store.getComments(proj.id);
    assert.equal(listedForCarol[0].canDelete, false);
    await assert.rejects(() => store.deleteComment(cBob1.id), /SOCIAL_FORBIDDEN/);

    // Bob (author) deletes cBob1
    await store.switchProfile(bob.id);
    await store.deleteComment(cBob1.id);
    assert.equal((await store.getComments(proj.id)).length, 1);

    // Alice (project owner) deletes Bob's remaining comment cBob2
    await store.switchProfile(alice.id);
    const listedForAlice = await store.getComments(proj.id);
    assert.equal(listedForAlice[0].canDelete, true);
    await store.deleteComment(cBob2.id);
    assert.equal((await store.getComments(proj.id)).length, 0);

    // Add a new comment by Carol and a project by Bob, then Alice likes & comments on Bob's project
    await store.switchProfile(bob.id);
    const bobProj = await store.createProject({ title: 'Bob Project', modality: 'video' });
    await store.switchProfile(carol.id);
    await store.addComment(proj.id, 'Carol on Alice');
    await store.switchProfile(alice.id);
    await store.toggleLike(bobProj.id);
    await store.addComment(bobProj.id, 'Alice on Bob');

    // Reload round trip before delete
    const reloaded = new SocialStore(dir);
    const stBefore = await reloaded.getState();
    assert.equal(stBefore.me, alice.id);
    assert.equal(stBefore.profiles.length, 3);
    const aliceView = stBefore.profiles.find((p) => p.id === alice.id);
    assert.equal(aliceView?.projectCount, 1);
    assert.equal(aliceView?.likesReceived, 1);
    assert.equal(aliceView?.commentsReceived, 1);
    assert.deepEqual(aliceView?.modalities, [{ modality: 'audio', count: 1 }]);

    // Deleting Alice cascades her project, likes/comments on her project, her likes/comments on Bob's project, and media
    const afterDelete = await reloaded.deleteProfile(alice.id);
    assert.equal(afterDelete.me, bob.id);
    assert.equal(afterDelete.profiles.length, 2);

    const remainingProjects = await reloaded.listProjects({ sort: 'new' });
    assert.equal(remainingProjects.length, 1);
    assert.equal(remainingProjects[0].id, bobProj.id);
    assert.equal(remainingProjects[0].likeCount, 0);
    assert.equal(remainingProjects[0].commentCount, 0);

    // Media files deleted best-effort
    await assert.rejects(() => stat(path.join(store.mediaDir, avatarFile)));
    await assert.rejects(() => stat(path.join(store.mediaDir, coverFile)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('corrupt file recovery renames bad file and reports recovered once', async () => {
  const dir = await makeTmp('corrupt');
  try {
    await writeFile(path.join(dir, 'social.json'), '{not valid json', 'utf8');
    const store = new SocialStore(dir);
    const s1 = await store.getState();
    assert.equal(s1.recovered, true);
    assert.equal(s1.me, null);
    assert.deepEqual(s1.profiles, []);

    const s2 = await store.getState();
    assert.equal(s2.recovered, false);

    const entries = await readdir(dir);
    assert.ok(entries.some((name) => name.startsWith('social.json.corrupt-')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('linked folder stats with 3 PNGs where 2 have LabelMe JSON, and path is never exposed in views', async () => {
  const dir = await makeTmp('stats');
  const datasetDir = await makeTmp('dataset');
  try {
    await writeFile(path.join(datasetDir, 'img1.png'), TINY_PNG);
    await writeFile(path.join(datasetDir, 'img1.json'), '{"shapes":[]}');
    await writeFile(path.join(datasetDir, 'img2.png'), TINY_PNG);
    await writeFile(path.join(datasetDir, 'img2.json'), '{"shapes":[]}');
    await writeFile(path.join(datasetDir, 'img3.png'), TINY_PNG);

    const store = new SocialStore(dir);
    await store.createProfile({ handle: 'tester', name: 'Tester' });
    const proj = await store.createProject({ title: 'Signs', modality: 'image-2d' });
    const linked = await store.linkFolder(proj.id, datasetDir);

    assert.ok(linked.folder);
    assert.equal(linked.folder.name, path.basename(datasetDir));
    assert.equal('path' in linked.folder, false);
    assert.equal(linked.folder.stats.total, 3);
    assert.equal(linked.folder.stats.labeled, 2);
    assert.equal(linked.folder.stats.truncated, false);

    // Add label for 3rd image and refreshStats
    await writeFile(path.join(datasetDir, 'img3.json'), '{"shapes":[]}');
    const refreshed = await store.refreshStats(proj.id);
    assert.equal(refreshed.folder?.stats.total, 3);
    assert.equal(refreshed.folder?.stats.labeled, 3);

    // `other` modality cannot link a folder
    const otherProj = await store.createProject({ title: 'Notes', modality: 'other' });
    await assert.rejects(() => store.linkFolder(otherProj.id, datasetDir), /SOCIAL_INVALID_INPUT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(datasetDir, { recursive: true, force: true });
  }
});

test('oversize store file recovery and feed sorting (new vs top)', async () => {
  const dir = await makeTmp('oversize');
  try {
    await writeFile(path.join(dir, 'social.json'), 'x'.repeat(2048), 'utf8');
    const store = new SocialStore(dir, { maxBytes: 1024 });
    const s = await store.getState();
    assert.equal(s.recovered, true);
    assert.equal(s.profiles.length, 0);

    const a = await store.createProfile({ handle: 'alpha', name: 'Alpha' });
    const p1 = await store.createProject({ title: 'First', modality: 'image-2d' });
    const p2 = await store.createProject({ title: 'Second', modality: 'text-multimodal' });
    await store.toggleLike(p1.id);

    const byNew = await store.listProjects({ sort: 'new' });
    assert.equal(byNew[0].id, p2.id);
    const byTop = await store.listProjects({ sort: 'top' });
    assert.equal(byTop[0].id, p1.id);
    assert.equal(byTop[0].likeCount, 1);

    // Owner filter
    const mine = await store.listProjects({ ownerId: a.id, sort: 'new' });
    assert.equal(mine.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failed save drops the cached change, so the next call reads what is on disk', async () => {
  const dir = await makeTmp('savefail');
  try {
    const store = new SocialStore(dir);
    await store.createProfile({ handle: 'ada', name: 'Ada' });
    const realFile = store.file;
    store.file = path.join(dir, 'missing-sub', 'social.json');
    await assert.rejects(() => store.createProfile({ handle: 'bob', name: 'Bob' }), /SOCIAL_SAVE_FAILED/);
    store.file = realFile;
    const st = await store.getState();
    assert.deepEqual(st.profiles.map((p) => p.handle), ['ada']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
