'use strict';

const DRIVE_SETTINGS_KEY = 'fuel_tracker_google_drive_v13';
let driveSettings = {};
let driveTimer;
let driveBusy = false;
let driveQueued = false;
let driveConflict = null;

function loadDriveSettings() {
  try {
    driveSettings = JSON.parse(localStorage.getItem(DRIVE_SETTINGS_KEY)) || {};
  } catch (_) {
    driveSettings = {};
  }
  $('driveUrl').value = driveSettings.url || '';
}

function driveConfigured() {
  return !!(driveSettings.url && driveSettings.key);
}

function updateDriveUI() {
  const connected = driveConfigured();
  $('driveConfigBadge').textContent = connected ? 'Google Drive: настроен' : 'Google Drive: не е настроен';
  $('driveConfigBadge').classList.toggle('sync-on', connected);
  $('driveToggleBtn').classList.toggle('connected', connected);
  $('syncDriveBtn').disabled = !connected || driveBusy;
  $('saveDriveSettingsBtn').disabled = driveBusy;
  $('driveConflictActions').hidden = !driveConflict;
  $('downloadDriveCopyBtn').disabled = driveBusy || !driveConflict?.data;
  $('useDriveCopyBtn').disabled = driveBusy || !driveConflict?.data;
}

function setSyncStatus(message, type = '') {
  const status = $('syncStatus');
  status.textContent = message;
  status.className = ('sync-status ' + type).trim();
  $('driveQuickStatus').textContent = ({ busy:'синхронизира…', ok:'синхронизирано', local:'локално', warn:'локално', error:'грешка' })[type] || 'не е настроен';
  const icon = $('driveIconStatus');
  icon.textContent = ({ busy:'…', ok:'OK', warn:'!', error:'!' })[type] || 'Drive';
  icon.title = message;
  icon.className = ('drive-icon-status ' + (type || 'neutral')).trim();
}

function saveDriveSettings() {
  const url = $('driveUrl').value.trim();
  const key = $('driveKey').value.trim() || (url === driveSettings.url ? driveSettings.key : '');
  if (!/^https:\/\/script\.google\.com\/(?:macros\/s|a\/macros\/[^/]+\/s)\/[A-Za-z0-9_-]+\/exec$/.test(url) || !key || key.length < 32) {
    setSyncStatus('Въведи адрес от Google Apps Script, завършващ на /exec, и ключ с поне 32 знака.', 'warn');
    return;
  }
  if (url !== driveSettings.url || key !== driveSettings.key) {
    driveSettings = { url, key };
    driveConflict = null;
    localStorage.setItem(DRIVE_SETTINGS_KEY, JSON.stringify(driveSettings));
  }
  $('driveKey').value = '';
  syncGoogleDrive();
}

async function driveRequest(action, payload = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(driveSettings.url, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ action, key: driveSettings.key, ...payload }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error('connection');
    const result = await response.json();
    if (!result.ok) throw new Error(result.code);
    return result;
  } finally {
    clearTimeout(timeout);
  }
}

function driveContent(data) {
  const profiles = data.carProfiles.map(({ createdAt, ...profile }) => profile);
  return JSON.stringify([data.entries, profiles]);
}

async function driveFingerprint(content) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function hasDriveData(data) {
  return data.entries.length > 0 || data.carProfiles.some(car =>
    car.id !== DEFAULT_CAR_ID || car.name !== DEFAULT_CAR_NAME ||
    Object.values(car.documents || {}).some(Boolean) ||
    (car.maintenance?.oilHistory || []).length || (car.maintenance?.repairs || []).length
  );
}

function rememberDriveState(revision, fingerprint) {
  driveSettings.baseline = { revision, fingerprint };
  localStorage.setItem(DRIVE_SETTINGS_KEY, JSON.stringify(driveSettings));
}

function normalizeDriveCopy(remote) {
  if (typeof remote.revision !== 'string' || !remote.data ||
      remote.data.app !== 'fuel-tracker-manual' || !Array.isArray(remote.data.entries) ||
      !Array.isArray(remote.data.carProfiles) || !remote.data.carProfiles.length) {
    throw new Error('bad_data');
  }
  const normalized = {
    ...remote.data,
    entries: normalizeDataPayload(remote.data),
    carProfiles: remote.data.carProfiles.map(normalizeCarProfile).filter(Boolean)
  };
  if (normalized.entries.length !== remote.data.entries.length ||
      normalized.carProfiles.length !== remote.data.carProfiles.length) throw new Error('bad_data');
  return normalized;
}

function applyDriveCopy(data) {
  entries = data.entries;
  carProfiles = data.carProfiles;
  saveLocal();
  render();
}

async function syncGoogleDrive() {
  if (!driveConfigured()) return;
  if (driveBusy) {
    driveQueued = true;
    return;
  }
  if (!navigator.onLine) {
    setSyncStatus('Няма интернет връзка. Данните са запазени локално.', 'warn');
    return;
  }
  driveBusy = true;
  clearTimeout(driveTimer);
  updateDriveUI();
  setSyncStatus('Синхронизиране с Google Drive…', 'busy');
  try {
    const remote = await driveRequest('load');
    const local = JSON.parse(JSON.stringify(dataPayload()));
    const localContent = driveContent(local);
    const fingerprint = await driveFingerprint(localContent);
    const baseline = driveSettings.baseline;
    driveConflict = null;

    if (remote.revision === null && remote.data === null) {
      if (baseline) throw new Error('missing_file');
      if (!hasDriveData(local)) {
        setSyncStatus('Google Drive е свързан. Няма записи за качване.', 'ok');
        return;
      }
    } else {
      const cloud = normalizeDriveCopy(remote);
      const cloudFingerprint = await driveFingerprint(driveContent(cloud));
      if (cloudFingerprint === fingerprint) {
        rememberDriveState(remote.revision, fingerprint);
        setSyncStatus('Данните са синхронизирани с Google Drive.', 'ok');
        return;
      }
      if ((!baseline && !hasDriveData(local)) || baseline?.fingerprint === fingerprint) {
        if (driveContent(dataPayload()) !== localContent) {
          driveQueued = true;
          return;
        }
        applyDriveCopy(cloud);
        rememberDriveState(remote.revision, await driveFingerprint(driveContent(dataPayload())));
        setSyncStatus('Данните са заредени от Google Drive.', 'ok');
        return;
      }
      if (baseline?.revision !== remote.revision) {
        driveConflict = remote;
        setSyncStatus('Локалното копие и копието в Google Drive се различават. Изтегли двете копия преди да избереш кое да използваш.', 'warn');
        return;
      }
    }

    const saved = await driveRequest('save', { data: local, revision: remote.revision });
    if (typeof saved.revision !== 'string') throw new Error('bad_data');
    rememberDriveState(saved.revision, fingerprint);
    setSyncStatus('Данните са записани в Google Drive.', 'ok');
  } catch (err) {
    if (err.message === 'conflict') {
      driveQueued = true;
      return;
    }
    const messages = {
      unauthorized: 'Ключът за Google Drive е грешен или не е настроен в Apps Script.',
      missing_file: 'Файлът в Google Drive липсва. Провери дали е преместен или изтрит.',
      duplicate: 'Открити са два файла fuel_tracker_sync.json в Google Drive.',
      bad_data: 'Копието в Google Drive е с неочакван формат. Локалните данни са запазени.',
      busy: 'Google Drive е зает. Опитай отново след малко.'
    };
    setSyncStatus(messages[err.message] || 'Връзката с Google Drive е прекъсната. Данните са запазени локално.', 'error');
  } finally {
    driveBusy = false;
    updateDriveUI();
    if (driveQueued) {
      driveQueued = false;
      scheduleDriveSave();
    }
  }
}

function scheduleDriveSave() {
  if (!driveConfigured()) return;
  if (driveBusy) {
    driveQueued = true;
    return;
  }
  clearTimeout(driveTimer);
  driveTimer = setTimeout(syncGoogleDrive, 700);
}

async function useDriveCopy() {
  if (!driveConflict?.data || driveBusy) return;
  const remote = driveConflict;
  if (!confirm('Да заредя ли копието от Google Drive? Първо ще изтегля резервно копие на локалните данни.')) return;
  driveBusy = true;
  try {
    exportJson();
    applyDriveCopy(normalizeDriveCopy(remote));
    rememberDriveState(remote.revision, await driveFingerprint(driveContent(dataPayload())));
    driveConflict = null;
  } catch (_) {
    setSyncStatus('Копието от Google Drive не можа да се зареди.', 'error');
    return;
  } finally {
    driveBusy = false;
    updateDriveUI();
  }
  syncGoogleDrive();
}

function initDriveSync() {
  loadDriveSettings();
  $('saveDriveSettingsBtn').addEventListener('click', saveDriveSettings);
  $('syncDriveBtn').addEventListener('click', syncGoogleDrive);
  $('downloadDriveCopyBtn').addEventListener('click', () => {
    if (driveConflict?.data) downloadJson(driveConflict.data, 'fuel-drive-' + todayISO() + '.json');
  });
  $('useDriveCopyBtn').addEventListener('click', useDriveCopy);
  window.addEventListener('online', scheduleDriveSave);
}
