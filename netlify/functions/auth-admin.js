'use strict';

const {
  handlePreflight,
  jsonResponse,
  getClientIp,
  checkRateLimit,
  parseJsonBody,
  getNormalizedPath,
  cleanSecret,
  createHttpError
} = require('./_lib/http');
const {
  getDb,
  getAuthAdmin,
  verifyCaller,
  getCallerProfile,
  writeAuditLog
} = require('./_lib/firebase-admin');

const ALLOWED_EXAM_CATEGORIES = [
  'CUET',
  'NEET',
  'JEE',
  'NDA',
  'CTET',
  'PTET',
  'UPSC',
  'SCHOOL'
];

exports.handler = async (event) => {
  const pre = handlePreflight(event);
  if (pre) return pre;

  if (event.httpMethod !== 'POST') {
    return jsonResponse(event, 405, { success: false, error: 'Method not allowed. Use POST.' });
  }

  const ip = getClientIp(event);
  const path = getNormalizedPath(event);
  if (!checkRateLimit(`${ip}:${path}`, 40, 60000)) {
    return jsonResponse(event, 429, { success: false, error: 'Too many requests. Please retry after 60s.' });
  }

  try {
    const caller = await verifyCaller(event);
    const body = parseJsonBody(event);
    const action = body.action || path;

    if (action.endsWith('bootstrap-super-admin')) {
      return await handleBootstrapSuperAdmin(event, caller, body);
    }
    if (action.endsWith('create-institute')) {
      return await handleCreateInstitute(event, caller, body);
    }
    if (action.endsWith('provision-member')) {
      return await handleProvisionMember(event, caller, body);
    }
    if (action.endsWith('redeem-invite')) {
      return await handleRedeemInvite(event, caller, body);
    }

    return jsonResponse(event, 404, { success: false, error: `Unknown auth-admin route: ${path}` });
  } catch (err) {
    return jsonResponse(event, err.statusCode || 400, {
      success: false,
      error: err.message || 'Authentication / Provisioning failed.'
    });
  }
};

async function handleBootstrapSuperAdmin(event, caller, body) {
  const expectedSecret = cleanSecret(process.env.BOOTSTRAP_SECRET);
  const providedSecret = String(body.bootstrapSecret || '').trim();

  if (!expectedSecret || providedSecret !== expectedSecret) {
    throw createHttpError('Invalid BOOTSTRAP_SECRET.', 403);
  }

  const db = getDb();
  const auth = getAuthAdmin();
  const settingsRef = db.collection('platformSettings').doc('global');
  const settingsSnap = await settingsRef.get();

  if (settingsSnap.exists && settingsSnap.data().superAdminProvisioned === true) {
    throw createHttpError('Super Admin has already been provisioned.', 409);
  }

  await auth.setCustomUserClaims(caller.uid, { role: 'super_admin' });

  const nowIso = new Date().toISOString();
  await db.collection('users').doc(caller.uid).set({
    uid: caller.uid,
    email: caller.email,
    name: String(body.name || 'ASVIRO Super Admin').trim().slice(0, 80),
    role: 'super_admin',
    instituteId: '',
    status: 'active',
    createdAt: nowIso
  });

  await settingsRef.set(
    {
      superAdminProvisioned: true,
      maintenanceMode: false,
      aiEnabled: true,
      updatedAt: nowIso
    },
    { merge: true }
  );

  await writeAuditLog({
    actorUid: caller.uid,
    actorRole: 'super_admin',
    instituteId: '',
    action: 'BOOTSTRAP_SUPER_ADMIN',
    details: `Root Super Admin provisioned for ${caller.email}`
  });

  return jsonResponse(event, 200, {
    success: true,
    message: 'Super Admin provisioned successfully.',
    role: 'super_admin'
  });
}

async function handleCreateInstitute(event, caller, body) {
  const callerProfile = await getCallerProfile(caller.uid);
  if (!callerProfile || callerProfile.role !== 'super_admin' || callerProfile.status !== 'active') {
    throw createHttpError('Unauthorized: Only an active Super Admin can create institutes.', 403);
  }

  const name = String(body.name || '').trim();
  const code = String(body.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  const ownerName = String(body.ownerName || '').trim();
  const ownerEmail = String(body.ownerEmail || '').trim().toLowerCase();
  const ownerPassword = String(body.ownerPassword || '');
  const plan = String(body.plan || 'pilot_free').trim();
  const logoUrl = String(body.logoUrl || '').trim();
  const accentColor = String(body.accentColor || '#06B6D4').trim();
  const maxStudents = Math.min(10000, Math.max(10, Number(body.maxStudents) || 500));
  const maxTeachers = Math.min(1000, Math.max(1, Number(body.maxTeachers) || 25));

  const rawExams = Array.isArray(body.enabledExams) ? body.enabledExams : [];
  const enabledExams = [
    ...new Set(
      rawExams
        .map((e) => String(e).trim().toUpperCase())
        .filter((e) => ALLOWED_EXAM_CATEGORIES.includes(e))
    )
  ];

  if (name.length < 2) throw createHttpError('Institute Name must be at least 2 characters.', 400);
  if (code.length < 2 || code.length > 12) {
    throw createHttpError('Short Code must be 2–12 alphanumeric characters.', 400);
  }
  if (ownerName.length < 2) throw createHttpError('Owner Name is required.', 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
    throw createHttpError('Invalid Owner Email address.', 400);
  }
  if (ownerPassword.length < 8) {
    throw createHttpError('Owner password must be at least 8 characters.', 400);
  }
  if (enabledExams.length === 0) {
    throw createHttpError('Select at least one enabled exam category.', 400);
  }

  const db = getDb();
  const auth = getAuthAdmin();

  const dupSnap = await db.collection('institutes').where('code', '==', code).limit(1).get();
  if (!dupSnap.empty) {
    throw createHttpError(`Short Code "${code}" is already in use.`, 409);
  }

  const instituteId = `inst_${code.toLowerCase()}_${Date.now().toString(36)}`;
  let ownerUid = null;
  let createdNewAuth = false;

  try {
    const userRecord = await auth.createUser({
      email: ownerEmail,
      password: ownerPassword,
      displayName: ownerName
    });
    ownerUid = userRecord.uid;
    createdNewAuth = true;
  } catch (authErr) {
    if (authErr.code === 'auth/email-already-exists') {
      const existing = await auth.getUserByEmail(ownerEmail);
      const existingDoc = await db.collection('users').doc(existing.uid).get();
      if (existingDoc.exists && existingDoc.data().role) {
        throw createHttpError('This email already belongs to an active user role.', 409);
      }
      ownerUid = existing.uid;
    } else {
      throw createHttpError(authErr.message || 'Failed to create owner login.', 400);
    }
  }

  try {
    await auth.setCustomUserClaims(ownerUid, { role: 'institute_owner', instituteId });
    const nowIso = new Date().toISOString();

    await db.collection('institutes').doc(instituteId).set({
      name,
      code,
      logoUrl,
      accentColor,
      status: 'active',
      enabledExams,
      maxStudents,
      maxTeachers,
      studentCount: 0,
      teacherCount: 0,
      plan,
      ownerUid,
      ownerEmail,
      createdAt: nowIso,
      updatedAt: nowIso
    });

    await db.collection('users').doc(ownerUid).set({
      uid: ownerUid,
      email: ownerEmail,
      name: ownerName,
      role: 'institute_owner',
      instituteId,
      batchIds: [],
      status: 'active',
      createdAt: nowIso
    });

    await writeAuditLog({
      actorUid: caller.uid,
      actorRole: 'super_admin',
      instituteId,
      action: 'CREATE_INSTITUTE',
      details: `Created ${name} (${code}) with exams [${enabledExams.join(', ')}]`
    });

    return jsonResponse(event, 200, {
      success: true,
      message: 'Institute & Owner account created successfully.',
      instituteId
    });
  } catch (dbErr) {
    if (createdNewAuth && ownerUid) {
      await auth.deleteUser(ownerUid).catch(() => {});
    }
    throw createHttpError(`Institute setup failed: ${dbErr.message}`, 500);
  }
}

async function handleProvisionMember(event, caller, body) {
  const callerProfile = await getCallerProfile(caller.uid);
  if (!callerProfile || callerProfile.role !== 'institute_owner' || callerProfile.status !== 'active') {
    throw createHttpError('Unauthorized: Only active Institute Owners can provision members.', 403);
  }

  const db = getDb();
  const auth = getAuthAdmin();
  const instituteId = callerProfile.instituteId;
  const instRef = db.collection('institutes').doc(instituteId);
  const instSnap = await instRef.get();

  if (!instSnap.exists || instSnap.data().status !== 'active') {
    throw createHttpError('Your institute is suspended or missing.', 403);
  }
  const institute = instSnap.data();

  const role = body.role === 'teacher' ? 'teacher' : 'student';
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const batchId = String(body.batchId || '').trim();
  const assignedSubject = role === 'teacher' ? String(body.assignedSubject || 'ALL').trim() : '';

  if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
    throw createHttpError('Valid name, email, and 8+ character password are required.', 400);
  }

  if (role === 'student' && (Number(institute.studentCount) || 0) >= (Number(institute.maxStudents) || 500)) {
    throw createHttpError('Student seat limit reached for this institute.', 403);
  }
  if (role === 'teacher' && (Number(institute.teacherCount) || 0) >= (Number(institute.maxTeachers) || 25)) {
    throw createHttpError('Teacher seat limit reached for this institute.', 403);
  }

  if (batchId) {
    const batchSnap = await db.collection('batches').doc(batchId).get();
    if (!batchSnap.exists || batchSnap.data().instituteId !== instituteId) {
      throw createHttpError('Selected batch does not belong to your institute.', 403);
    }
  }

  const created = await auth.createUser({ email, password, displayName: name });
  try {
    await auth.setCustomUserClaims(created.uid, { role, instituteId });
    const nowIso = new Date().toISOString();

    await db.collection('users').doc(created.uid).set({
      uid: created.uid,
      email,
      name,
      role,
      instituteId,
      assignedSubject,
      batchIds: batchId ? [batchId] : [],
      status: 'active',
      createdAt: nowIso
    });

    const countField = role === 'student' ? 'studentCount' : 'teacherCount';
    await instRef.update({
      [countField]: (Number(institute[countField]) || 0) + 1,
      updatedAt: nowIso
    });

    return jsonResponse(event, 200, {
      success: true,
      message: `${role === 'teacher' ? 'Teacher' : 'Student'} account provisioned.`,
      uid: created.uid,
      role
    });
  } catch (err) {
    await auth.deleteUser(created.uid).catch(() => {});
    throw createHttpError(`Member creation failed: ${err.message}`, 500);
  }
}

async function handleRedeemInvite(event, caller, body) {
  const code = String(body.code || '').trim().toUpperCase();
  const name = String(body.name || caller.name || 'Candidate').trim();
  if (!code) throw createHttpError('Access code is required.', 400);

  const db = getDb();
  const auth = getAuthAdmin();

  const existingProfile = await getCallerProfile(caller.uid);
  if (existingProfile && existingProfile.role) {
    throw createHttpError('Your account is already linked to an institute.', 409);
  }

  const codeRef = db.collection('accessCodes').doc(code);
  const codeSnap = await codeRef.get();
  if (!codeSnap.exists) {
    throw createHttpError('Invalid access code.', 400);
  }

  const codeDoc = codeSnap.data();
  if (!codeDoc.active) {
    throw createHttpError('This access code has been disabled by the institute.', 400);
  }
  if ((Number(codeDoc.usedCount) || 0) >= (Number(codeDoc.maxUses) || 1)) {
    throw createHttpError('This access code has reached its maximum usage limit.', 400);
  }

  const instRef = db.collection('institutes').doc(codeDoc.instituteId);
  const instSnap = await instRef.get();
  if (!instSnap.exists || instSnap.data().status !== 'active') {
    throw createHttpError('Institute is currently inactive.', 403);
  }
  const institute = instSnap.data();

  const role = codeDoc.role === 'teacher' ? 'teacher' : 'student';
  const assignedSubject = role === 'teacher' ? String(codeDoc.assignedSubject || 'ALL').trim() : '';

  await auth.setCustomUserClaims(caller.uid, { role, instituteId: codeDoc.instituteId });
  const nowIso = new Date().toISOString();

  await db.collection('users').doc(caller.uid).set({
    uid: caller.uid,
    email: caller.email,
    name,
    role,
    instituteId: codeDoc.instituteId,
    assignedSubject,
    batchIds: codeDoc.batchId ? [codeDoc.batchId] : [],
    status: 'active',
    createdAt: nowIso
  });

  await codeRef.update({ usedCount: (Number(codeDoc.usedCount) || 0) + 1 });
  const countField = role === 'student' ? 'studentCount' : 'teacherCount';
  await instRef.update({ [countField]: (Number(institute[countField]) || 0) + 1 });

  return jsonResponse(event, 200, {
    success: true,
    role,
    instituteName: institute.name
  });
}
