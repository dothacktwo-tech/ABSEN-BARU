export type BulkImportMode = 'create_only' | 'fill_empty' | 'overwrite';

export type BulkMatchBy = 'old_nis' | 'nisn' | 'rfid' | 'name_class' | 'name' | null;

export interface ExistingStudentRecord {
  id: number;
  nisn: string;
  username: string;
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  rfid_uid: string | null;
  password_hash: string | null;
}

export interface BulkFieldChanges {
  nisn?: string;
  full_name?: string;
  gender?: 'L' | 'P';
  class_name?: string;
  username?: string;
  rfid_uid?: string | null;
}

export interface ValidatedBulkStudentItem {
  row: number;
  nisn: string;
  old_nisn?: string;
  full_name: string;
  gender: 'L' | 'P';
  class_name: string;
  username: string;
  has_custom_password: boolean;
  password_mode: 'default_nisn' | 'custom' | 'keep_existing';
  password_protected?: boolean;
  rfid_uid: string | null;
  action: 'create' | 'update' | 'skip' | 'error';
  existing_student_id?: number;
  existing_nisn?: string;
  existing_full_name?: string;
  match_by: BulkMatchBy;
  is_nis_correction: boolean;
  reason?: string;
  changes: string[];
  patch: BulkFieldChanges;
  rawPassword: string;
}

export interface BulkValidationSummary {
  total: number;
  toCreate: number;
  toUpdate: number;
  toSkip: number;
  invalid: number;
  existingMatched: number;
  nisCorrections: number;
  rfidAdditions: number;
  protectedPasswords: number;
  newClasses: string[];
}

export interface BulkValidationReport {
  mode: BulkImportMode;
  summary: BulkValidationSummary;
  items: ValidatedBulkStudentItem[];
}

export interface SwapParkInstruction {
  studentId: number;
  parkNisn: boolean;
  parkUsername: boolean;
  parkRfid: boolean;
  originalNisn: string;
  originalUsername: string;
  originalRfid: string | null;
}

export function resolveBulkImportMode(body: {
  importMode?: unknown;
  mode?: unknown;
  updateExisting?: unknown;
}): BulkImportMode {
  const rawMode =
    typeof body.importMode === 'string'
      ? body.importMode.trim().toLowerCase()
      : typeof body.mode === 'string'
        ? body.mode.trim().toLowerCase()
        : '';

  if (rawMode === 'create_only' || rawMode === 'skip' || rawMode === 'new_only') {
    return 'create_only';
  }
  if (rawMode === 'fill_empty' || rawMode === 'update_empty' || rawMode === 'partial') {
    return 'fill_empty';
  }
  if (rawMode === 'overwrite' || rawMode === 'replace' || rawMode === 'update') {
    return 'overwrite';
  }
  if (typeof body.updateExisting === 'boolean') {
    return body.updateExisting ? 'overwrite' : 'create_only';
  }
  return 'fill_empty';
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeClass(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseGenderValue(raw: unknown): {
  provided: boolean;
  value: 'L' | 'P';
  error?: string;
} {
  const cleaned = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!cleaned) {
    return { provided: false, value: 'L' };
  }
  if (
    cleaned === 'l' ||
    cleaned === 'laki-laki' ||
    cleaned === 'laki laki' ||
    cleaned === 'lk' ||
    cleaned === 'pria' ||
    cleaned === 'm' ||
    cleaned === 'male'
  ) {
    return { provided: true, value: 'L' };
  }
  if (
    cleaned === 'p' ||
    cleaned === 'perempuan' ||
    cleaned === 'pr' ||
    cleaned === 'wanita' ||
    cleaned === 'f' ||
    cleaned === 'female'
  ) {
    return { provided: true, value: 'P' };
  }
  return {
    provided: true,
    value: 'L',
    error: `Jenis Kelamin "${String(raw)}" tidak valid (gunakan L atau P).`,
  };
}

function sanitizeUsernameValue(raw: string, fallbackNisn: string): {
  provided: boolean;
  value: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { provided: false, value: fallbackNisn };
  }
  if (trimmed.length < 3 || trimmed.length > 40) {
    return {
      provided: true,
      value: trimmed,
      error: 'Username harus 3–40 karakter.',
    };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return {
      provided: true,
      value: trimmed,
      error: 'Username hanya boleh berisi huruf, angka, titik (.), garis bawah (_), atau tanda hubung (-).',
    };
  }
  return { provided: true, value: trimmed };
}

interface ParsedInternalRow {
  rowNum: number;
  nisn: string;
  oldNisn: string;
  fullName: string;
  className: string;
  classProvided: boolean;
  genderProvided: boolean;
  genderValue: 'L' | 'P';
  usernameProvided: boolean;
  usernameValue: string;
  rawPassword: string;
  rfidUid: string | null;
  baseErrors: string[];
  existing?: ExistingStudentRecord;
  matchBy: BulkMatchBy;
}

export function validateBulkStudentBatch(params: {
  rows: unknown[];
  existingStudents: ExistingStudentRecord[];
  existingClassNames: string[];
  importMode: BulkImportMode;
  resetBlankPassword: boolean;
}): BulkValidationReport {
  const { rows, existingStudents, existingClassNames, importMode, resetBlankPassword } = params;

  const classByLower = new Map(existingClassNames.map((c) => [c.trim().toLowerCase(), c.trim()]));
  const byNisn = new Map<string, ExistingStudentRecord>();
  const byUsernameLower = new Map<string, ExistingStudentRecord>();
  const byRfidUpper = new Map<string, ExistingStudentRecord>();
  const byNameClass = new Map<string, ExistingStudentRecord[]>();
  const byNameOnly = new Map<string, ExistingStudentRecord[]>();

  for (const s of existingStudents) {
    const cleanNisn = String(s.nisn || '').trim();
    const cleanUser = String(s.username || cleanNisn).trim();
    const cleanRfid = s.rfid_uid ? String(s.rfid_uid).trim().toUpperCase() : null;
    const cleanName = String(s.full_name || '').trim();
    const cleanClass = String(s.class_name || '').trim();

    const normalized: ExistingStudentRecord = {
      ...s,
      nisn: cleanNisn,
      username: cleanUser || cleanNisn,
      full_name: cleanName,
      class_name: cleanClass,
      rfid_uid: cleanRfid,
    };

    if (cleanNisn) byNisn.set(cleanNisn, normalized);
    if (normalized.username) byUsernameLower.set(normalized.username.toLowerCase(), normalized);
    if (cleanRfid) byRfidUpper.set(cleanRfid, normalized);

    const nName = normalizeName(cleanName);
    const nClass = normalizeClass(cleanClass);
    if (nName) {
      const listByName = byNameOnly.get(nName) || [];
      listByName.push(normalized);
      byNameOnly.set(nName, listByName);

      if (nClass && nClass !== 'belum ada kelas') {
        const ncKey = `${nName}||${nClass}`;
        const listByNC = byNameClass.get(ncKey) || [];
        listByNC.push(normalized);
        byNameClass.set(ncKey, listByNC);
      }
    }
  }

  // Pass 1: Parse fields & perform Smart Identity Matching so NIS corrections/swaps keep the right student ID
  const parsedRows: ParsedInternalRow[] = [];
  const claimedStudentIdRow = new Map<number, number>();

  for (let i = 0; i < rows.length; i++) {
    const raw = (rows[i] ?? {}) as Record<string, unknown>;
    const rowNum = i + 1;

    const rawNis = raw.nis ?? raw.nisn;
    const nisn =
      typeof rawNis === 'string' || typeof rawNis === 'number' ? String(rawNis).trim() : '';

    const rawOldNis = raw.old_nis ?? raw.old_nisn ?? raw.nis_lama ?? raw.nisn_lama;
    const oldNisn =
      typeof rawOldNis === 'string' || typeof rawOldNis === 'number'
        ? String(rawOldNis).trim()
        : '';

    const rawName = raw.full_name ?? raw.nama;
    const fullName = typeof rawName === 'string' ? rawName.trim() : '';

    const rawClass = raw.class_name ?? raw.kelas;
    const className = typeof rawClass === 'string' ? rawClass.trim() : '';
    const classProvided = className.length > 0;

    const genderCheck = parseGenderValue(raw.gender ?? raw.jenis_kelamin);
    const rawUsername = typeof raw.username === 'string' ? raw.username.trim() : '';
    const rawPassword = typeof raw.password === 'string' ? raw.password.trim() : '';
    const rawRfid =
      typeof raw.rfid_uid === 'string'
        ? raw.rfid_uid.trim().toUpperCase()
        : typeof raw.nomor_rfid === 'string'
          ? raw.nomor_rfid.trim().toUpperCase()
          : '';
    const rfidUid = rawRfid.length > 0 ? rawRfid : null;

    const usernameCheck = sanitizeUsernameValue(rawUsername, nisn);

    const baseErrors: string[] = [];
    if (!nisn || !fullName) {
      baseErrors.push('NIS dan Nama wajib diisi.');
    }
    if (nisn && nisn.length > 32) {
      baseErrors.push('NIS/NISN maksimal 32 karakter.');
    }
    if (genderCheck.error) {
      baseErrors.push(genderCheck.error);
    }
    if (nisn && usernameCheck.error) {
      baseErrors.push(usernameCheck.error);
    }
    if (rfidUid && !/^[A-Z0-9:_-]{4,32}$/.test(rfidUid)) {
      baseErrors.push('Format Nomor RFID tidak valid (4–32 karakter huruf/angka).');
    }
    if (rawPassword.length > 0 && rawPassword.length < 4) {
      baseErrors.push('Password minimal 4 karakter (atau kosongkan untuk default NISN).');
    }

    // Smart Identity Matching (protects attendance history during NIS correction or NIS swap)
    let existing: ExistingStudentRecord | undefined;
    let matchBy: BulkMatchBy = null;

    const nName = normalizeName(fullName);
    const nClass = normalizeClass(className);
    const nisnOwner = nisn ? byNisn.get(nisn) : undefined;
    const rfidOwner = rfidUid ? byRfidUpper.get(rfidUid) : undefined;

    if (oldNisn && byNisn.has(oldNisn)) {
      existing = byNisn.get(oldNisn);
      matchBy = 'old_nis';
    } else if (nisnOwner && nName && normalizeName(nisnOwner.full_name) === nName) {
      // Exact NIS + Name match
      existing = nisnOwner;
      matchBy = 'nisn';
    } else if (rfidOwner && nName && normalizeName(rfidOwner.full_name) === nName) {
      // Exact RFID + Name match (e.g. NIS was typo'd or swapped, RFID confirms identity)
      existing = rfidOwner;
      matchBy = 'rfid';
    } else if (nName && nClass && nClass !== 'belum ada kelas') {
      const ncMatches = byNameClass.get(`${nName}||${nClass}`) || [];
      if (ncMatches.length === 1) {
        // Unique Name + Class match — preserves student ID even when NIS changed or swapped!
        existing = ncMatches[0];
        matchBy = 'name_class';
      }
    }

    if (!existing && nName) {
      const nameMatches = byNameOnly.get(nName) || [];
      if (nameMatches.length === 1) {
        const candidate = nameMatches[0];
        const nisnBelongsToDifferentPerson =
          Boolean(nisnOwner) && normalizeName(nisnOwner!.full_name) !== nName;
        const rfidConfirms = Boolean(rfidUid && candidate.rfid_uid?.toUpperCase() === rfidUid);
        // Safe unique-name fallback when NIS collided with someone else, class was omitted, or RFID confirms
        if (nisnBelongsToDifferentPerson || !classProvided || rfidConfirms) {
          existing = candidate;
          matchBy = 'name';
        }
      }
    }

    if (!existing && nisnOwner) {
      // Fallback: same NIS, name spelling updated (e.g. "Ahmad Fauzy" -> "Ahmad Fauzi")
      existing = nisnOwner;
      matchBy = 'nisn';
    }

    // Require class for truly new students
    if (!existing && !classProvided) {
      baseErrors.push('Kelas wajib diisi untuk siswa baru.');
    }

    // Prevent two rows in the same file from targeting the exact same existing student
    if (existing) {
      const firstRow = claimedStudentIdRow.get(existing.id);
      if (firstRow !== undefined) {
        baseErrors.push(
          `Siswa "${existing.full_name}" (NIS ${existing.nisn}) muncul lebih dari sekali di dalam file (baris ${firstRow}).`
        );
      } else {
        claimedStudentIdRow.set(existing.id, rowNum);
      }
    }

    parsedRows.push({
      rowNum,
      nisn,
      oldNisn,
      fullName,
      className,
      classProvided,
      genderProvided: genderCheck.provided,
      genderValue: genderCheck.value,
      usernameProvided: usernameCheck.provided,
      usernameValue: usernameCheck.value,
      rawPassword,
      rfidUid,
      baseErrors,
      existing,
      matchBy,
    });
  }

  // Pass 1b: Compute intended final values, field-level patch, and preliminary action
  interface DraftItem {
    parsed: ParsedInternalRow;
    finalNisn: string;
    finalFullName: string;
    finalGender: 'L' | 'P';
    finalClassName: string;
    finalUsername: string;
    finalRfid: string | null;
    passwordMode: 'default_nisn' | 'custom' | 'keep_existing';
    passwordProtected: boolean;
    changes: string[];
    patch: BulkFieldChanges;
    isNisCorrection: boolean;
    addsRfid: boolean;
    action: 'create' | 'update' | 'skip' | 'error';
    errors: string[];
    skipReason?: string;
  }

  const drafts: DraftItem[] = parsedRows.map((p) => {
    const errors = [...p.baseErrors];
    const existing = p.existing;

    if (!existing) {
      // Brand new student
      const finalNisn = p.nisn;
      const finalUsername = p.usernameProvided ? p.usernameValue : finalNisn;
      const finalClassName = p.className || 'Belum Ada Kelas';
      const isDefaultPw = p.rawPassword.length === 0 || p.rawPassword === finalNisn;
      const passwordMode: DraftItem['passwordMode'] = isDefaultPw ? 'default_nisn' : 'custom';

      return {
        parsed: p,
        finalNisn,
        finalFullName: p.fullName,
        finalGender: p.genderValue,
        finalClassName,
        finalUsername,
        finalRfid: p.rfidUid,
        passwordMode,
        passwordProtected: false,
        changes: ['Siswa baru'],
        patch: {},
        isNisCorrection: false,
        addsRfid: Boolean(p.rfidUid),
        action: errors.length > 0 ? 'error' : 'create',
        errors,
      };
    }

    // Existing matched student
    const isNisCorrection = Boolean(p.nisn && p.nisn !== existing.nisn);

    if (importMode === 'create_only') {
      return {
        parsed: p,
        finalNisn: existing.nisn,
        finalFullName: existing.full_name,
        finalGender: existing.gender,
        finalClassName: existing.class_name || 'Belum Ada Kelas',
        finalUsername: existing.username,
        finalRfid: existing.rfid_uid,
        passwordMode: 'keep_existing',
        passwordProtected: Boolean(existing.password_hash),
        changes: [],
        patch: {},
        isNisCorrection,
        addsRfid: Boolean(!existing.rfid_uid && p.rfidUid),
        action: errors.length > 0 ? 'error' : 'skip',
        errors,
        skipReason: isNisCorrection
          ? `Siswa "${existing.full_name}" sudah terdaftar dengan NIS ${existing.nisn} (dilewati pada mode Upload Baru).`
          : !existing.rfid_uid && p.rfidUid
            ? 'Siswa sudah terdaftar dan belum memiliki RFID (pilih "Update Saja" untuk melengkapi RFID).'
            : 'Siswa sudah terdaftar (dilewati pada mode Upload Baru).',
      };
    }

    const patch: BulkFieldChanges = {};
    const changes: string[] = [];

    if (importMode === 'fill_empty') {
      // Only fill fields that are currently empty in DB; never overwrite filled data
      let finalNisn = existing.nisn;
      if (!existing.nisn && p.nisn) {
        finalNisn = p.nisn;
        patch.nisn = finalNisn;
        changes.push(`NIS: Kosong → ${finalNisn}`);
      }

      let finalFullName = existing.full_name;
      if (!existing.full_name && p.fullName) {
        finalFullName = p.fullName;
        patch.full_name = finalFullName;
        changes.push(`Nama: Kosong → ${finalFullName}`);
      }

      let finalGender: 'L' | 'P' = existing.gender || 'L';
      if (!existing.gender && p.genderProvided) {
        finalGender = p.genderValue;
        patch.gender = finalGender;
        changes.push(`JK: Kosong → ${finalGender}`);
      }

      let finalClassName = existing.class_name || 'Belum Ada Kelas';
      if (
        (!existing.class_name || existing.class_name === 'Belum Ada Kelas') &&
        p.classProvided &&
        p.className !== 'Belum Ada Kelas'
      ) {
        finalClassName = p.className;
        patch.class_name = finalClassName;
        changes.push(`Kelas: Kosong → ${finalClassName}`);
      }

      let finalUsername = existing.username || finalNisn;
      if (!existing.username && (p.usernameProvided || finalNisn)) {
        finalUsername = p.usernameProvided ? p.usernameValue : finalNisn;
        patch.username = finalUsername;
        changes.push(`Username: Kosong → ${finalUsername}`);
      }

      let finalRfid = existing.rfid_uid;
      let addsRfid = false;
      if (!existing.rfid_uid && p.rfidUid) {
        finalRfid = p.rfidUid;
        patch.rfid_uid = finalRfid;
        addsRfid = true;
        changes.push(`RFID: Kosong → ${finalRfid}`);
      }

      const hasChangedPassword = Boolean(existing.password_hash);
      let passwordMode: DraftItem['passwordMode'] = 'keep_existing';
      if (!hasChangedPassword && p.rawPassword.length > 0 && p.rawPassword !== finalNisn) {
        passwordMode = 'custom';
        changes.push('Password: Diisi (Kustom)');
      }

      let action: DraftItem['action'] = errors.length > 0 ? 'error' : 'update';
      let skipReason: string | undefined;
      if (errors.length === 0 && changes.length === 0) {
        action = 'skip';
        if (isNisCorrection) {
          skipReason = `NIS berbeda (${existing.nisn} → ${p.nisn}). Pilih "Ubah Data Lama" untuk mengoreksi NIS tanpa mengubah riwayat absensi.`;
        } else if (p.rfidUid && existing.rfid_uid && p.rfidUid !== existing.rfid_uid.toUpperCase()) {
          skipReason = `Nomor RFID sudah terisi (${existing.rfid_uid}). Pilih "Ubah Data Lama" jika ingin mengganti kartu.`;
        } else {
          skipReason = 'Data siswa sudah terisi lengkap (tidak ada kolom kosong yang perlu dilengkapi).';
        }
      }

      return {
        parsed: p,
        finalNisn,
        finalFullName,
        finalGender,
        finalClassName,
        finalUsername,
        finalRfid,
        passwordMode,
        passwordProtected: hasChangedPassword,
        changes,
        patch,
        isNisCorrection: false,
        addsRfid,
        action,
        errors,
        skipReason,
      };
    }

    // Mode: 'overwrite' — update ONLY fields that differ (non-empty CSV values), keeping student.id & attendance history intact
    let finalNisn = existing.nisn;
    if (p.nisn && p.nisn !== existing.nisn) {
      finalNisn = p.nisn;
      patch.nisn = finalNisn;
      changes.push(`NIS: ${existing.nisn} → ${finalNisn} (riwayat absensi tetap aman)`);
    }

    let finalFullName = existing.full_name;
    if (p.fullName && p.fullName !== existing.full_name) {
      finalFullName = p.fullName;
      patch.full_name = finalFullName;
      changes.push(`Nama: ${existing.full_name} → ${finalFullName}`);
    }

    let finalGender: 'L' | 'P' = existing.gender || 'L';
    if (p.genderProvided && p.genderValue !== existing.gender) {
      finalGender = p.genderValue;
      patch.gender = finalGender;
      changes.push(`JK: ${existing.gender} → ${finalGender}`);
    }

    let finalClassName = existing.class_name || 'Belum Ada Kelas';
    if (p.classProvided && p.className.toLowerCase() !== (existing.class_name || '').toLowerCase()) {
      finalClassName = p.className;
      patch.class_name = finalClassName;
      changes.push(`Kelas: ${existing.class_name || 'Kosong'} → ${finalClassName}`);
    }

    let finalUsername = existing.username || existing.nisn;
    if (p.usernameProvided) {
      if (p.usernameValue.toLowerCase() !== finalUsername.toLowerCase()) {
        finalUsername = p.usernameValue;
        patch.username = finalUsername;
        changes.push(`Username: ${existing.username || '-'} → ${finalUsername}`);
      }
    } else if (
      finalNisn !== existing.nisn &&
      (!existing.username || existing.username.toLowerCase() === existing.nisn.toLowerCase())
    ) {
      // Automatically keep default username in sync with corrected NIS
      finalUsername = finalNisn;
      patch.username = finalUsername;
      changes.push(`Username: ${existing.username || existing.nisn} → ${finalUsername}`);
    }

    let finalRfid = existing.rfid_uid;
    let addsRfid = false;
    if (p.rfidUid && (existing.rfid_uid || '').toUpperCase() !== p.rfidUid) {
      addsRfid = !existing.rfid_uid;
      finalRfid = p.rfidUid;
      patch.rfid_uid = finalRfid;
      changes.push(`RFID: ${existing.rfid_uid || 'Kosong'} → ${finalRfid}`);
    }

    // Strict password protection: if a student has ALREADY changed their default password
    // (`existing.password_hash` is set), NEVER reset it back to default or overwrite it via bulk update.
    const hasChangedPassword = Boolean(existing.password_hash);
    let passwordMode: DraftItem['passwordMode'] = 'keep_existing';
    if (!hasChangedPassword) {
      if (p.rawPassword.length > 0 && p.rawPassword !== finalNisn && p.rawPassword !== existing.nisn) {
        passwordMode = 'custom';
        changes.push('Password: Diisi (Kustom)');
      }
    }
    void resetBlankPassword;

    let action: DraftItem['action'] = errors.length > 0 ? 'error' : 'update';
    let skipReason: string | undefined;
    if (errors.length === 0 && changes.length === 0) {
      action = 'skip';
      skipReason = hasChangedPassword && (p.rawPassword === finalNisn || p.rawPassword === existing.nisn)
        ? 'Data sudah sama · Password baru siswa tetap dijaga (tidak direset ke default).'
        : 'Data sudah sama persis (tidak ada kolom yang perlu diubah).';
    }

    return {
      parsed: p,
      finalNisn,
      finalFullName,
      finalGender,
      finalClassName,
      finalUsername,
      finalRfid,
      passwordMode,
      passwordProtected: hasChangedPassword,
      changes,
      patch,
      isNisCorrection: Boolean(patch.nisn),
      addsRfid,
      action,
      errors,
      skipReason,
    };
  });

  // Pass 2: Intra-file duplicate checks on intended final values
  const seenNisn = new Map<string, number>();
  const seenUsername = new Map<string, number>();
  const seenRfid = new Map<string, number>();

  for (const d of drafts) {
    if (d.action === 'error' || d.action === 'skip') continue;

    if (d.finalNisn) {
      const prev = seenNisn.get(d.finalNisn);
      if (prev !== undefined) {
        d.errors.push(`Duplikat NIS "${d.finalNisn}" di dalam file (sama dengan baris ${prev}).`);
        d.action = 'error';
      } else {
        seenNisn.set(d.finalNisn, d.parsed.rowNum);
      }
    }

    if (d.finalUsername) {
      const uLower = d.finalUsername.toLowerCase();
      const prev = seenUsername.get(uLower);
      if (prev !== undefined) {
        d.errors.push(
          `Duplikat Username "${d.finalUsername}" di dalam file (sama dengan baris ${prev}).`
        );
        d.action = 'error';
      } else {
        seenUsername.set(uLower, d.parsed.rowNum);
      }
    }

    if (d.finalRfid) {
      const prev = seenRfid.get(d.finalRfid);
      if (prev !== undefined) {
        d.errors.push(
          `Duplikat Nomor RFID "${d.finalRfid}" di dalam file (sama dengan baris ${prev}).`
        );
        d.action = 'error';
      } else {
        seenRfid.set(d.finalRfid, d.parsed.rowNum);
      }
    }
  }

  // Pass 3: Swap-aware cross-database conflict checks (fixed-point up to 3 rounds)
  for (let round = 0; round < 3; round++) {
    const activeUpdates = new Map<
      number,
      { nisn: string; usernameLower: string; rfidUpper: string | null }
    >();
    for (const d of drafts) {
      if (d.action === 'update' && d.parsed.existing) {
        activeUpdates.set(d.parsed.existing.id, {
          nisn: d.finalNisn,
          usernameLower: d.finalUsername.toLowerCase(),
          rfidUpper: d.finalRfid ? d.finalRfid.toUpperCase() : null,
        });
      }
    }

    let anyNewError = false;
    for (const d of drafts) {
      if (d.action === 'error' || d.action === 'skip') continue;
      const selfId = d.parsed.existing?.id;

      // Check NIS collision
      if (d.finalNisn) {
        const owner = byNisn.get(d.finalNisn);
        if (owner && owner.id !== selfId) {
          const ownerNext = activeUpdates.get(owner.id);
          const ownerVacates = Boolean(ownerNext && ownerNext.nisn !== d.finalNisn);
          if (!ownerVacates) {
            d.errors.push(
              `NIS "${d.finalNisn}" masih dipakai oleh ${owner.full_name} (${owner.class_name || '-'}). Untuk menukar NIS tanpa mengubah riwayat absensi, sertakan juga baris ${owner.full_name} dengan NIS barunya.`
            );
            d.action = 'error';
            anyNewError = true;
          }
        }
      }

      // Check Username collision
      if (d.finalUsername) {
        const uLower = d.finalUsername.toLowerCase();
        const owner = byUsernameLower.get(uLower);
        if (owner && owner.id !== selfId) {
          const ownerNext = activeUpdates.get(owner.id);
          const ownerVacates = Boolean(ownerNext && ownerNext.usernameLower !== uLower);
          if (!ownerVacates) {
            d.errors.push(
              `Username "${d.finalUsername}" sudah dipakai siswa lain (${owner.full_name}).`
            );
            d.action = 'error';
            anyNewError = true;
          }
        }
      }

      // Check RFID collision
      if (d.finalRfid) {
        const rUpper = d.finalRfid.toUpperCase();
        const owner = byRfidUpper.get(rUpper);
        if (owner && owner.id !== selfId) {
          const ownerNext = activeUpdates.get(owner.id);
          const ownerVacates = Boolean(ownerNext && ownerNext.rfidUpper !== rUpper);
          if (!ownerVacates) {
            d.errors.push(
              `Nomor RFID "${d.finalRfid}" sudah terdaftar pada ${owner.full_name} (${owner.nisn}).`
            );
            d.action = 'error';
            anyNewError = true;
          }
        }
      }
    }

    if (!anyNewError) break;
  }

  // Build final output items & summary
  const newClassSet = new Set<string>();
  let existingMatched = 0;
  let nisCorrections = 0;
  let rfidAdditions = 0;
  let protectedPasswords = 0;

  const items: ValidatedBulkStudentItem[] = drafts.map((d) => {
    if (d.parsed.existing) existingMatched++;
    if (d.action === 'update' && d.isNisCorrection) nisCorrections++;
    if ((d.action === 'update' || d.action === 'create') && d.addsRfid) rfidAdditions++;
    if (d.parsed.existing && d.passwordProtected) protectedPasswords++;

    if (
      (d.action === 'create' || (d.action === 'update' && d.patch.class_name)) &&
      d.finalClassName &&
      d.finalClassName !== 'Belum Ada Kelas' &&
      !classByLower.has(d.finalClassName.toLowerCase())
    ) {
      newClassSet.add(d.finalClassName);
    }

    let reason: string | undefined;
    if (d.action === 'error') {
      reason = d.errors.join(' ');
    } else if (d.action === 'skip') {
      reason = d.skipReason || 'Dilewati.';
    } else if (d.action === 'update') {
      reason = d.changes.join(' · ');
    } else {
      reason =
        d.passwordMode === 'default_nisn'
          ? 'Siswa baru · Password default (NISN)'
          : 'Siswa baru · Password kustom';
    }

    return {
      row: d.parsed.rowNum,
      nisn: d.finalNisn,
      old_nisn: d.parsed.oldNisn || undefined,
      full_name: d.finalFullName,
      gender: d.finalGender,
      class_name: d.finalClassName,
      username: d.finalUsername,
      has_custom_password: d.passwordMode === 'custom' || d.passwordProtected,
      password_mode: d.passwordMode,
      password_protected: d.passwordProtected,
      rfid_uid: d.finalRfid,
      action: d.action,
      existing_student_id: d.parsed.existing?.id,
      existing_nisn: d.parsed.existing?.nisn,
      existing_full_name: d.parsed.existing?.full_name,
      match_by: d.parsed.matchBy,
      is_nis_correction: d.isNisCorrection,
      reason,
      changes: d.changes,
      patch: d.patch,
      rawPassword: d.parsed.rawPassword,
    };
  });

  return {
    mode: importMode,
    items,
    summary: {
      total: items.length,
      toCreate: items.filter((it) => it.action === 'create').length,
      toUpdate: items.filter((it) => it.action === 'update').length,
      toSkip: items.filter((it) => it.action === 'skip').length,
      invalid: items.filter((it) => it.action === 'error').length,
      existingMatched,
      nisCorrections,
      rfidAdditions,
      protectedPasswords,
      newClasses: Array.from(newClassSet),
    },
  };
}

/**
 * Computes Phase-1 temporary parking instructions so cyclic / pairwise swaps
 * (e.g. Siswa A 000122 <-> Siswa B 000123) never hit UNIQUE constraint errors
 * while preserving every student's primary key ID and full attendance history.
 */
export function computeTwoPhaseSwapPlan(
  items: ValidatedBulkStudentItem[],
  existingStudents: ExistingStudentRecord[]
): SwapParkInstruction[] {
  const existingById = new Map(existingStudents.map((s) => [s.id, s]));
  const wantedNisns = new Set<string>();
  const wantedUsernames = new Set<string>();
  const wantedRfids = new Set<string>();

  for (const it of items) {
    if (it.action === 'create') {
      if (it.nisn) wantedNisns.add(it.nisn);
      if (it.username) wantedUsernames.add(it.username.toLowerCase());
      if (it.rfid_uid) wantedRfids.add(it.rfid_uid.toUpperCase());
    } else if (it.action === 'update') {
      if (it.patch.nisn) wantedNisns.add(it.patch.nisn);
      if (it.patch.username) wantedUsernames.add(it.patch.username.toLowerCase());
      if (it.patch.rfid_uid) wantedRfids.add(it.patch.rfid_uid.toUpperCase());
    }
  }

  const plan: SwapParkInstruction[] = [];
  for (const it of items) {
    if (it.action !== 'update' || !it.existing_student_id) continue;
    const orig = existingById.get(it.existing_student_id);
    if (!orig) continue;

    const parkNisn = Boolean(it.patch.nisn && wantedNisns.has(orig.nisn));
    const parkUsername = Boolean(
      it.patch.username && orig.username && wantedUsernames.has(orig.username.toLowerCase())
    );
    const parkRfid = Boolean(
      it.patch.rfid_uid && orig.rfid_uid && wantedRfids.has(orig.rfid_uid.toUpperCase())
    );

    if (parkNisn || parkUsername || parkRfid) {
      plan.push({
        studentId: orig.id,
        parkNisn,
        parkUsername,
        parkRfid,
        originalNisn: orig.nisn,
        originalUsername: orig.username,
        originalRfid: orig.rfid_uid,
      });
    }
  }

  return plan;
}
