const SYNC_FILE_NAME = 'fuel_tracker_sync.json';

function doPost(e) {
  let request;
  try {
    request = JSON.parse(e.postData.contents);
  } catch (_) {
    return reply_({ ok: false, code: 'bad_request' });
  }

  const key = PropertiesService.getScriptProperties().getProperty('FUEL_TRACKER_SYNC_KEY');
  if (!matchesKey_(key, request && request.key)) {
    return reply_({ ok: false, code: 'unauthorized' });
  }
  if (!['load', 'save'].includes(request.action)) {
    return reply_({ ok: false, code: 'bad_request' });
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply_({ ok: false, code: 'busy' });
  try {
    const files = DriveApp.getRootFolder().getFilesByName(SYNC_FILE_NAME);
    const file = files.hasNext() ? files.next() : null;
    if (files.hasNext()) return reply_({ ok: false, code: 'duplicate' });
    const current = file ? file.getBlob().getDataAsString('UTF-8') : null;
    const revision = current === null ? null : revision_(current);
    if (request.action === 'load') {
      return reply_({ ok: true, revision, data: current === null ? null : JSON.parse(current) });
    }
    if (request.revision !== revision) return reply_({ ok: false, code: 'conflict' });
    const data = request.data;
    if (!data || data.app !== 'fuel-tracker-manual' ||
        !Array.isArray(data.entries) || !Array.isArray(data.carProfiles)) {
      return reply_({ ok: false, code: 'bad_request' });
    }
    const content = JSON.stringify(data);
    if (file) file.setContent(content);
    else DriveApp.createFile(SYNC_FILE_NAME, content, MimeType.PLAIN_TEXT);
    return reply_({ ok: true, revision: revision_(content) });
  } catch (_) {
    return reply_({ ok: false, code: 'drive_error' });
  } finally {
    lock.releaseLock();
  }
}

function matchesKey_(expected, supplied) {
  if (typeof expected !== 'string' || expected.length < 32 ||
      typeof supplied !== 'string' || supplied.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  return difference === 0;
}

function revision_(content) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, content, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest);
}

function reply_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
