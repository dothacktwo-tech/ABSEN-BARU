import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Power,
  Printer,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  User,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, fetchClassOptions, invalidateClassOptionsCache } from '../lib/api';
import { useSearchDebounce } from '../lib/useDebounce';
import type {
  AuthUser,
  ClassOption,
  PaginationMeta,
  StudentGender,
  StudentItem,
  StudentPasswordRequest,
  StudentReactivationRequest,
} from '../types';
import { ConfirmModal } from './ConfirmModal';
import { Pagination } from './Pagination';
import { TableSkeletonRows } from './Skeleton';

const BulkImportStudentsModal = lazy(() =>
  import('./BulkImportStudentsModal').then((m) => ({ default: m.BulkImportStudentsModal }))
);

const BulkStudentStatusModal = lazy(() =>
  import('./BulkStudentStatusModal').then((m) => ({ default: m.BulkStudentStatusModal }))
);

interface StudentsViewProps {
  currentUser: AuthUser;
  openRegisterSignal?: number;
  onOpenStudentReport?: () => void;
}

export function StudentsView({ currentUser, openRegisterSignal = 0, onOpenStudentReport }: StudentsViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const canEditStudent = currentUser.role === 'admin';
  const [students, setStudents] = useState<StudentItem[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [totalRegisteredCards, setTotalRegisteredCards] = useState(0);
  const [totalActiveStudents, setTotalActiveStudents] = useState(0);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [search, setSearch] = useState('');
  const debouncedSearch = useSearchDebounce(search, 450, 3);
  const [filterClassId, setFilterClassId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [passwordRequests, setPasswordRequests] = useState<StudentPasswordRequest[]>([]);
  const [totalPendingRequests, setTotalPendingRequests] = useState(0);
  const [reqPage, setReqPage] = useState(1);
  const [reqLimit, setReqLimit] = useState(5);
  const [reqSearch, setReqSearch] = useState('');
  const debouncedReqSearch = useSearchDebounce(reqSearch, 450, 3);
  const [reqPagination, setReqPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 5,
    total: 0,
    totalPages: 1,
  });
  const [reqLoading, setReqLoading] = useState(false);
  const [selectedPendingIds, setSelectedPendingIds] = useState<Set<number>>(new Set());
  const [bulkVerifying, setBulkVerifying] = useState(false);
  const [verifyAllConfirmOpen, setVerifyAllConfirmOpen] = useState(false);

  // Admin-only Pending Student Account Reactivation Queue
  const [reactivationRequests, setReactivationRequests] = useState<StudentReactivationRequest[]>([]);
  const [totalPendingReactivations, setTotalPendingReactivations] = useState(0);
  const [reactPage, setReactPage] = useState(1);
  const [reactLimit, setReactLimit] = useState(5);
  const [reactSearch, setReactSearch] = useState('');
  const debouncedReactSearch = useSearchDebounce(reactSearch, 450, 3);
  const [reactPagination, setReactPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 5,
    total: 0,
    totalPages: 1,
  });
  const [reactLoading, setReactLoading] = useState(false);
  const [verifyingReactId, setVerifyingReactId] = useState<number | null>(null);
  const [selectedReactIds, setSelectedReactIds] = useState<Set<number>>(new Set());
  const [bulkReactVerifying, setBulkReactVerifying] = useState(false);
  const [verifyAllReactConfirmOpen, setVerifyAllReactConfirmOpen] = useState(false);

  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkStatusModalOpen, setBulkStatusModalOpen] = useState(false);
  const [bulkStatusInitialScope, setBulkStatusInitialScope] = useState<
    'selected' | 'class' | 'all' | undefined
  >(undefined);
  const [bulkStatusInitialActive, setBulkStatusInitialActive] = useState(true);

  // Add/Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<StudentItem | null>(null);
  const [rfidUid, setRfidUid] = useState('');
  const [nisn, setNisn] = useState('');
  const [username, setUsername] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [showStudentPassword, setShowStudentPassword] = useState(false);
  const [resetPasswordToDefault, setResetPasswordToDefault] = useState(false);
  const [fullName, setFullName] = useState('');
  const [gender, setGender] = useState<StudentGender>('L');
  const [classId, setClassId] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  // Confirm delete state
  const [deleteTarget, setDeleteTarget] = useState<StudentItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Admin Bulk Delete selection state
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Auto-focus ref for USB RFID Reader keyboard emulator
  const rfidInputRef = useRef<HTMLInputElement>(null);
  const nisnInputRef = useRef<HTMLInputElement>(null);

  // Load cached lightweight class options once
  useEffect(() => {
    void fetchClassOptions()
      .then(setClasses)
      .catch((err) => console.error('Failed to load class options:', err));
  }, []);

  // Reset to page 1 whenever filters change
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filterClassId, filterStatus]);

  // Clear bulk selection when page, limit, or filters change
  useEffect(() => {
    setSelectedIds(new Set());
  }, [page, limit, debouncedSearch, filterClassId, filterStatus]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (filterClassId) params.set('classId', filterClassId);
      if (filterStatus) params.set('status', filterStatus);

      const stuRes = await apiFetch<{
        students: StudentItem[];
        totalRegisteredCards: number;
        totalActiveStudents: number;
        pagination: PaginationMeta;
      }>(`/api/students?${params.toString()}`);

      setStudents(stuRes.students);
      setTotalRegisteredCards(stuRes.totalRegisteredCards);
      setTotalActiveStudents(stuRes.totalActiveStudents ?? stuRes.students.length);
      setPagination(stuRes.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data siswa.');
    } finally {
      setLoading(false);
    }
  }, [page, limit, debouncedSearch, filterClassId, filterStatus]);

  // Reset pending verification page & selection when search/pagination changes
  useEffect(() => {
    setReqPage(1);
  }, [debouncedReqSearch]);

  useEffect(() => {
    setSelectedPendingIds(new Set());
  }, [reqPage, reqLimit, debouncedReqSearch]);

  const loadPasswordRequests = useCallback(async () => {
    if (!isAdmin) return;
    setReqLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(reqPage),
        limit: String(reqLimit),
      });
      if (debouncedReqSearch.trim()) {
        params.set('search', debouncedReqSearch.trim());
      }
      const res = await apiFetch<{
        requests: StudentPasswordRequest[];
        totalPending: number;
        pagination: PaginationMeta;
      }>(`/api/students/password-requests?${params.toString()}`);
      setPasswordRequests(res.requests);
      setTotalPendingRequests(res.totalPending ?? res.pagination?.total ?? res.requests.length);
      if (res.pagination) {
        setReqPagination(res.pagination);
        if (res.pagination.page !== reqPage) {
          setReqPage(res.pagination.page);
        }
      }
    } catch {
      // ignore if non-admin
    } finally {
      setReqLoading(false);
    }
  }, [isAdmin, reqPage, reqLimit, debouncedReqSearch]);

  useEffect(() => {
    setReactPage(1);
  }, [debouncedReactSearch]);

  useEffect(() => {
    setSelectedReactIds(new Set());
  }, [reactPage, reactLimit, debouncedReactSearch]);

  const loadReactivationRequests = useCallback(async () => {
    if (!isAdmin) return;
    setReactLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(reactPage),
        limit: String(reactLimit),
      });
      if (debouncedReactSearch.trim()) {
        params.set('search', debouncedReactSearch.trim());
      }
      const res = await apiFetch<{
        requests: StudentReactivationRequest[];
        totalPending: number;
        pagination: PaginationMeta;
      }>(`/api/students/reactivation-requests?${params.toString()}`);
      setReactivationRequests(res.requests);
      setTotalPendingReactivations(res.totalPending ?? res.pagination?.total ?? res.requests.length);
      if (res.pagination) {
        setReactPagination(res.pagination);
        if (res.pagination.page !== reactPage) {
          setReactPage(res.pagination.page);
        }
      }
    } catch {
      // ignore if non-admin
    } finally {
      setReactLoading(false);
    }
  }, [isAdmin, reactPage, reactLimit, debouncedReactSearch]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    void loadPasswordRequests();
  }, [loadPasswordRequests]);

  useEffect(() => {
    void loadReactivationRequests();
  }, [loadReactivationRequests]);

  // Automatically focus RFID UID input whenever modal opens
  useEffect(() => {
    if (modalOpen) {
      const timer = window.setTimeout(() => {
        rfidInputRef.current?.focus();
        rfidInputRef.current?.select();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [modalOpen]);

  const openCreate = useCallback(() => {
    setEditingStudent(null);
    setRfidUid('');
    setNisn('');
    setUsername('');
    setStudentPassword('');
    setShowStudentPassword(false);
    setResetPasswordToDefault(false);
    setFullName('');
    setGender('L');
    setClassId(classes[0] ? String(classes[0].id) : '');
    setParentPhone('');
    setIsActive(true);
    setError('');
    setModalOpen(true);
  }, [classes]);

  useEffect(() => {
    if (openRegisterSignal > 0 && canEditStudent) {
      openCreate();
    }
  }, [openRegisterSignal, canEditStudent, openCreate]);

  function openEdit(student: StudentItem) {
    setEditingStudent(student);
    setRfidUid(student.rfid_uid || '');
    setNisn(student.nisn);
    setUsername(student.username || student.nisn);
    setStudentPassword('');
    setShowStudentPassword(false);
    setResetPasswordToDefault(false);
    setFullName(student.full_name);
    setGender(student.gender === 'P' ? 'P' : 'L');
    setClassId(student.class_id ? String(student.class_id) : '');
    setParentPhone(student.parent_phone || '');
    setIsActive(student.is_active !== false);
    setError('');
    setModalOpen(true);
  }

  async function handleToggleActive(student: StudentItem) {
    if (!isAdmin) return;
    setTogglingId(student.id);
    setError('');
    setFeedback('');
    const nextActive = !student.is_active;
    const wasAutoMissed = student.deactivated_reason === 'auto_missed_card';
    const wasAutoPasswordExpired = student.deactivated_reason === 'auto_password_expired';
    try {
      const updated = await apiFetch<{
        id: number;
        is_active: boolean;
        missed_card_count: number;
        deactivated_reason: string;
      }>(`/api/students/${student.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setStudents((prev) =>
        prev.map((s) =>
          s.id === student.id
            ? {
                ...s,
                is_active: updated.is_active,
                missed_card_count: updated.missed_card_count,
                deactivated_reason: updated.deactivated_reason,
              }
            : s
        )
      );
      setTotalActiveStudents((prev) => prev + (nextActive ? 1 : -1));
      setFeedback(
        nextActive
          ? wasAutoMissed || (student.missed_card_count ?? 0) > 0
            ? `Siswa ${student.full_name} berhasil diaktifkan kembali dan hitungan kartu ketinggalan direset ke 0/3.`
            : wasAutoPasswordExpired
              ? `Siswa ${student.full_name} berhasil diaktifkan kembali dengan masa tenggang ganti password baru.`
              : `Siswa ${student.full_name} berhasil diaktifkan kembali.`
          : `Siswa ${student.full_name} berhasil dinonaktifkan.`
      );
      if (nextActive) {
        void loadReactivationRequests();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status siswa.');
    } finally {
      setTogglingId(null);
    }
  }

  async function handleVerifyPassword(studentId: number, action: 'approve' | 'reject') {
    if (!isAdmin) return;
    setVerifyingId(studentId);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ verified: boolean; message: string }>(
        `/api/students/${studentId}/password-verify`,
        {
          method: 'POST',
          body: JSON.stringify({ action }),
        }
      );
      setSelectedPendingIds((prev) => {
        if (!prev.has(studentId)) return prev;
        const next = new Set(prev);
        next.delete(studentId);
        return next;
      });
      setFeedback(res.message);
      await Promise.all([loadPasswordRequests(), loadData()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses verifikasi password siswa.');
    } finally {
      setVerifyingId(null);
    }
  }

  function toggleSelectPending(id: number) {
    setSelectedPendingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  const allPendingOnPageSelected =
    passwordRequests.length > 0 && passwordRequests.every((r) => selectedPendingIds.has(r.id));

  function toggleSelectAllPendingOnPage() {
    setSelectedPendingIds((prev) => {
      const next = new Set(prev);
      if (allPendingOnPageSelected) {
        passwordRequests.forEach((r) => next.delete(r.id));
      } else {
        passwordRequests.forEach((r) => next.add(r.id));
      }
      return next;
    });
  }

  async function handleBulkVerifySelected(action: 'approve' | 'reject') {
    if (!isAdmin) return;
    const ids = Array.from(selectedPendingIds);
    if (ids.length === 0) return;
    setBulkVerifying(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ processedCount: number; message: string }>(
        '/api/students/password-verify-bulk',
        {
          method: 'POST',
          body: JSON.stringify({ mode: 'selected', ids, action }),
        }
      );
      setSelectedPendingIds(new Set());
      setFeedback(res.message);
      await Promise.all([loadPasswordRequests(), loadData()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memproses verifikasi password terpilih.'
      );
    } finally {
      setBulkVerifying(false);
    }
  }

  async function handleVerifyAllPending() {
    if (!isAdmin) return;
    setBulkVerifying(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ processed: number; message: string }>(
        '/api/students/password-verify-bulk',
        {
          method: 'POST',
          body: JSON.stringify({ mode: 'all', action: 'approve' }),
        }
      );
      setVerifyAllConfirmOpen(false);
      setSelectedPendingIds(new Set());
      setReqSearch('');
      setReqPage(1);
      setFeedback(res.message);
      await Promise.all([loadPasswordRequests(), loadData()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memverifikasi seluruh permintaan password.'
      );
    } finally {
      setBulkVerifying(false);
    }
  }

  async function handleVerifyReactivation(studentId: number, action: 'approve' | 'reject') {
    if (!isAdmin) return;
    setVerifyingReactId(studentId);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ verified: boolean; message: string }>(
        `/api/students/${studentId}/reactivation-verify`,
        {
          method: 'POST',
          body: JSON.stringify({ action }),
        }
      );
      setSelectedReactIds((prev) => {
        if (!prev.has(studentId)) return prev;
        const next = new Set(prev);
        next.delete(studentId);
        return next;
      });
      setFeedback(res.message);
      await Promise.all([loadReactivationRequests(), loadData()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memproses pengajuan pengaktifan akun siswa.'
      );
    } finally {
      setVerifyingReactId(null);
    }
  }

  function toggleSelectReact(id: number) {
    setSelectedReactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  const allReactOnPageSelected =
    reactivationRequests.length > 0 &&
    reactivationRequests.every((r) => selectedReactIds.has(r.id));

  function toggleSelectAllReactOnPage() {
    setSelectedReactIds((prev) => {
      const next = new Set(prev);
      if (allReactOnPageSelected) {
        reactivationRequests.forEach((r) => next.delete(r.id));
      } else {
        reactivationRequests.forEach((r) => next.add(r.id));
      }
      return next;
    });
  }

  async function handleBulkVerifyReactSelected(action: 'approve' | 'reject') {
    if (!isAdmin) return;
    const ids = Array.from(selectedReactIds);
    if (ids.length === 0) return;
    setBulkReactVerifying(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ processedCount: number; message: string }>(
        '/api/students/reactivation-verify-bulk',
        {
          method: 'POST',
          body: JSON.stringify({ mode: 'selected', ids, action }),
        }
      );
      setSelectedReactIds(new Set());
      setFeedback(res.message);
      await Promise.all([loadReactivationRequests(), loadData()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memproses verifikasi pengaktifan akun terpilih.'
      );
    } finally {
      setBulkReactVerifying(false);
    }
  }

  async function handleVerifyAllReactivations() {
    if (!isAdmin) return;
    setBulkReactVerifying(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ processedCount: number; message: string }>(
        '/api/students/reactivation-verify-bulk',
        {
          method: 'POST',
          body: JSON.stringify({ mode: 'all', action: 'approve' }),
        }
      );
      setVerifyAllReactConfirmOpen(false);
      setSelectedReactIds(new Set());
      setReactSearch('');
      setReactPage(1);
      setFeedback(res.message);
      await Promise.all([loadReactivationRequests(), loadData()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal mengaktifkan seluruh pengajuan akun siswa.'
      );
    } finally {
      setBulkReactVerifying(false);
    }
  }

  function generateSampleUid() {
    const bytes = new Uint8Array(4);
    window.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    setRfidUid(hex);
    nisnInputRef.current?.focus();
  }

  const passwordChecks = {
    minLen: studentPassword.length >= 8,
    hasUpper: /[A-Z]/.test(studentPassword),
    hasDigit: /[0-9]/.test(studentPassword),
    hasSymbol: /[^A-Za-z0-9\s]/.test(studentPassword),
  };
  const passwordValidIfFilled =
    studentPassword.length === 0 ||
    (passwordChecks.minLen &&
      passwordChecks.hasUpper &&
      passwordChecks.hasDigit &&
      passwordChecks.hasSymbol);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (isAdmin && studentPassword.length > 0 && !passwordValidIfFilled) {
      setError(
        'Password siswa harus minimal 8 karakter serta mengandung 1 huruf besar, 1 angka, dan 1 simbol.'
      );
      return;
    }

    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        nisn: nisn.trim(),
        full_name: fullName.trim(),
        gender,
        class_id: classId ? Number(classId) : null,
        rfid_uid: rfidUid.trim().toUpperCase(),
        parent_phone: parentPhone.trim(),
        ...(isAdmin
          ? {
              username: username.trim() || nisn.trim(),
              is_active: isActive,
              ...(studentPassword.length > 0
                ? { password: studentPassword }
                : resetPasswordToDefault
                  ? { reset_password: true }
                  : {}),
            }
          : {}),
      };
      if (editingStudent) {
        const updated = await apiFetch<StudentItem>(`/api/students/${editingStudent.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setStudents((prev) => prev.map((s) => (s.id === editingStudent.id ? updated : s)));
        setFeedback(`Data siswa ${payload.full_name} berhasil diperbarui.`);
      } else {
        const created = await apiFetch<StudentItem>('/api/students', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setStudents((prev) => [created, ...prev].slice(0, limit));
        setPagination((prev) => ({
          ...prev,
          total: prev.total + 1,
          totalPages: Math.max(1, Math.ceil((prev.total + 1) / prev.limit)),
        }));
        if (created.rfid_uid) setTotalRegisteredCards((c) => c + 1);
        if (created.is_active) setTotalActiveStudents((c) => c + 1);
        setFeedback(`Siswa ${payload.full_name} berhasil didaftarkan.`);
      }
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan data siswa.');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/students/${deleteTarget.id}`, { method: 'DELETE' });
      setStudents((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      setPagination((prev) => {
        const nextTotal = Math.max(0, prev.total - 1);
        return {
          ...prev,
          total: nextTotal,
          totalPages: Math.max(1, Math.ceil(nextTotal / prev.limit)),
        };
      });
      if (deleteTarget.rfid_uid) setTotalRegisteredCards((c) => Math.max(0, c - 1));
      if (deleteTarget.is_active) setTotalActiveStudents((c) => Math.max(0, c - 1));
      setFeedback(`Data siswa ${deleteTarget.full_name} telah dihapus.`);
      setSelectedIds((prev) => {
        if (!prev.has(deleteTarget.id)) return prev;
        const next = new Set(prev);
        next.delete(deleteTarget.id);
        return next;
      });
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus siswa.');
    } finally {
      setDeleting(false);
    }
  }

  function toggleSelectStudent(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  const allOnPageSelected =
    students.length > 0 && students.every((s) => selectedIds.has(s.id));

  function toggleSelectAllOnPage() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        students.forEach((s) => next.delete(s.id));
      } else {
        students.forEach((s) => next.add(s.id));
      }
      return next;
    });
  }

  async function confirmBulkDelete() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkDeleting(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ deleted: number; message: string }>(
        '/api/students/bulk-delete',
        {
          method: 'POST',
          body: JSON.stringify({ ids }),
        }
      );
      setFeedback(res.message || `${res.deleted} data siswa berhasil dihapus.`);
      setSelectedIds(new Set());
      setBulkDeleteConfirmOpen(false);
      await Promise.all([loadData(), loadPasswordRequests()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus data siswa secara masal.');
    } finally {
      setBulkDeleting(false);
    }
  }

  const selectedStudentItems = students.filter((s) => selectedIds.has(s.id));
  const selectedSampleNames = selectedStudentItems.slice(0, 3).map((s) => s.full_name);

  function openBulkStatusModal(scope?: 'selected' | 'class' | 'all', defaultActive = true) {
    setBulkStatusInitialScope(scope);
    setBulkStatusInitialActive(defaultActive);
    setBulkStatusModalOpen(true);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Data Siswa & Kartu RFID</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>Total: {pagination.total} siswa</span>
            <span aria-hidden="true">·</span>
            <span>Aktif: {totalActiveStudents}</span>
            <span aria-hidden="true">·</span>
            <span>Kartu RFID terdaftar: {totalRegisteredCards}</span>
            {!canEditStudent && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-sky-700">Mode lihat data (Wali Kelas)</span>
              </>
            )}
          </div>
        </div>
        {canEditStudent && (
          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            {isAdmin && onOpenStudentReport && (
              <button
                type="button"
                onClick={onOpenStudentReport}
                className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 rounded-lg border border-sky-200 bg-sky-50/70 hover:bg-sky-100/80 px-3.5 py-2 text-xs font-semibold text-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="h-4 w-4 shrink-0" />
                <span>Cetak Laporan &amp; Akun</span>
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => openBulkStatusModal(selectedIds.size > 0 ? 'selected' : 'class', true)}
                className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100/80 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Power className="h-4 w-4 shrink-0" />
                <span>Aktif/Nonaktif Masal</span>
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setBulkModalOpen(true)}
                className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/80 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition-colors whitespace-nowrap shrink-0"
              >
                <Upload className="h-4 w-4 shrink-0" />
                <span>Upload Masal (CSV/Excel)</span>
              </button>
            )}
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex flex-1 sm:flex-none items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all whitespace-nowrap"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span>Tambah Siswa & Scan Kartu</span>
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback('')}
            className="text-emerald-700 hover:text-emerald-900"
            aria-label="Tutup pesan"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Admin-only Pending Student Account Reactivation Queue (Paginated + Bulk + Approve All) */}
      {isAdmin && (totalPendingReactivations > 0 || reactSearch.trim().length > 0) && (
        <section className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-100 text-rose-700 shrink-0">
                <ShieldAlert className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-rose-950 tabular-nums">
                  Verifikasi Pengaktifan Akun Siswa ({totalPendingReactivations} menunggu)
                </h2>
                <p className="text-xs text-rose-800">
                  Siswa nonaktif mengajukan aktivasi kembali agar bisa absensi RFID. Jika belum diproses manual, akun akan otomatis aktif dalam 1x24 jam.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedReactIds.size > 0 && (
                <>
                  <button
                    type="button"
                    disabled={bulkReactVerifying}
                    onClick={() => void handleBulkVerifyReactSelected('reject')}
                    className="rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    Tolak Terpilih ({selectedReactIds.size})
                  </button>
                  <button
                    type="button"
                    disabled={bulkReactVerifying}
                    onClick={() => void handleBulkVerifyReactSelected('approve')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <UserCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {bulkReactVerifying
                        ? 'Memproses...'
                        : `Aktifkan Terpilih (${selectedReactIds.size})`}
                    </span>
                  </button>
                </>
              )}

              {totalPendingReactivations > 0 && (
                <button
                  type="button"
                  disabled={bulkReactVerifying}
                  onClick={() => setVerifyAllReactConfirmOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>Aktifkan Semua ({totalPendingReactivations})</span>
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-rose-200/80 bg-white overflow-hidden">
            <div className="px-4 py-2.5 border-b border-rose-100 bg-rose-50/35 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allReactOnPageSelected}
                  onChange={toggleSelectAllReactOnPage}
                  disabled={reactLoading || reactivationRequests.length === 0}
                  aria-label="Pilih semua pengajuan pengaktifan akun di halaman ini"
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
                <span>Pilih semua di halaman ini ({reactivationRequests.length})</span>
              </label>

              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reactSearch}
                  onChange={(e) => setReactSearch(e.target.value)}
                  placeholder="Cari nama, NISN, atau kelas..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </div>

            {reactLoading ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                Memuat daftar pengajuan pengaktifan akun...
              </div>
            ) : reactivationRequests.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                Tidak ada pengajuan pengaktifan akun yang cocok dengan pencarian Anda.
              </div>
            ) : (
              <div className="divide-y divide-rose-200/60">
                {reactivationRequests.map((reqItem, reqIdx) => {
                  const queueNum = (reactPagination.page - 1) * reactPagination.limit + reqIdx + 1;
                  const isChecked = selectedReactIds.has(reqItem.id);
                  const requestedTimeLabel = reqItem.reactivation_requested_at
                    ? new Date(reqItem.reactivation_requested_at).toLocaleString('id-ID', {
                        timeZone: 'Asia/Jakarta',
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '';
                  return (
                    <div
                      key={reqItem.id}
                      className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                        isChecked ? 'bg-emerald-50/45' : 'hover:bg-rose-50/30'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectReact(reqItem.id)}
                          aria-label={`Pilih pengajuan pengaktifan ${reqItem.full_name}`}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
                        />
                        <span className="mt-0.5 font-mono text-xs font-semibold text-rose-700 tabular-nums shrink-0">
                          {queueNum}.
                        </span>
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs font-bold text-slate-900">{reqItem.full_name}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-500 tabular-nums">
                            <span className="font-mono">NISN {reqItem.nisn}</span>
                            <span aria-hidden="true">·</span>
                            <span>{reqItem.class_name}</span>
                            {requestedTimeLabel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Diajukan {requestedTimeLabel} WIB</span>
                              </>
                            )}
                          </div>
                          <div className="text-[11.5px] text-rose-700 font-medium">
                            Alasan nonaktif:{' '}
                            {reqItem.deactivated_reason_label ||
                              reqItem.deactivated_reason ||
                              'Dinonaktifkan oleh Administrator sekolah'}
                          </div>
                          {reqItem.reactivation_note && (
                            <div className="text-[11.5px] text-slate-600">
                              Catatan siswa: &ldquo;{reqItem.reactivation_note}&rdquo;
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={verifyingReactId === reqItem.id || bulkReactVerifying}
                          onClick={() => void handleVerifyReactivation(reqItem.id, 'reject')}
                          className="rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          Tolak
                        </button>
                        <button
                          type="button"
                          disabled={verifyingReactId === reqItem.id || bulkReactVerifying}
                          onClick={() => void handleVerifyReactivation(reqItem.id, 'approve')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          <UserCheck className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {verifyingReactId === reqItem.id ? 'Memproses...' : 'Verifikasi & Aktifkan'}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <Pagination
              meta={reactPagination}
              loading={reactLoading}
              limitOptions={[5, 10, 25, 50]}
              onPageChange={setReactPage}
              onLimitChange={(nextLimit) => {
                setReactLimit(nextLimit);
                setReactPage(1);
              }}
            />
          </div>
        </section>
      )}

      {/* Admin-only Pending Student Password Change Verification Queue (Paginated + Bulk + Verify All) */}
      {isAdmin && (totalPendingRequests > 0 || reqSearch.trim().length > 0) && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700 shrink-0">
                <KeyRound className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-amber-950 tabular-nums">
                  Verifikasi Ganti Password Siswa ({totalPendingRequests} menunggu)
                </h2>
                <p className="text-xs text-amber-800">
                  Siswa dapat menggunakan password barunya setelah Anda klik Verifikasi, atau akan otomatis terverifikasi dalam 1x24 jam.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedPendingIds.size > 0 && (
                <>
                  <button
                    type="button"
                    disabled={bulkVerifying}
                    onClick={() => void handleBulkVerifySelected('reject')}
                    className="rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    Tolak Terpilih ({selectedPendingIds.size})
                  </button>
                  <button
                    type="button"
                    disabled={bulkVerifying}
                    onClick={() => void handleBulkVerifySelected('approve')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {bulkVerifying
                        ? 'Memproses...'
                        : `Verifikasi Terpilih (${selectedPendingIds.size})`}
                    </span>
                  </button>
                </>
              )}

              {totalPendingRequests > 0 && (
                <button
                  type="button"
                  disabled={bulkVerifying}
                  onClick={() => setVerifyAllConfirmOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                  <span>Verifikasi Semua ({totalPendingRequests})</span>
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-amber-200/80 bg-white overflow-hidden">
            {/* Sub-header: select all on current page + search pending */}
            <div className="px-4 py-2.5 border-b border-amber-100 bg-amber-50/35 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allPendingOnPageSelected}
                  onChange={toggleSelectAllPendingOnPage}
                  disabled={reqLoading || passwordRequests.length === 0}
                  aria-label="Pilih semua permintaan ganti password di halaman ini"
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
                <span>Pilih semua di halaman ini ({passwordRequests.length})</span>
              </label>

              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reqSearch}
                  onChange={(e) => setReqSearch(e.target.value)}
                  placeholder="Cari nama, NISN, atau kelas..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-amber-500 focus:outline-none"
                />
              </div>
            </div>

            {reqLoading ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                Memuat daftar verifikasi password...
              </div>
            ) : passwordRequests.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-500">
                Tidak ada permintaan verifikasi password yang cocok dengan pencarian Anda.
              </div>
            ) : (
              <div className="divide-y divide-amber-200/60">
                {passwordRequests.map((reqItem, reqIdx) => {
                  const queueNum = (reqPagination.page - 1) * reqPagination.limit + reqIdx + 1;
                  const isChecked = selectedPendingIds.has(reqItem.id);
                  return (
                    <div
                      key={reqItem.id}
                      className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                        isChecked ? 'bg-emerald-50/45' : 'hover:bg-amber-50/30'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectPending(reqItem.id)}
                          aria-label={`Pilih verifikasi password ${reqItem.full_name}`}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer shrink-0"
                        />
                        <span className="mt-0.5 font-mono text-xs font-semibold text-amber-700 tabular-nums shrink-0">
                          {queueNum}.
                        </span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900">{reqItem.full_name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-slate-500 tabular-nums">
                            <span className="font-mono">NISN {reqItem.nisn}</span>
                            <span aria-hidden="true">·</span>
                            <span>{reqItem.class_name}</span>
                            {reqItem.pending_password_requested_at && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Diajukan {reqItem.pending_password_requested_at} WIB</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={verifyingId === reqItem.id || bulkVerifying}
                          onClick={() => void handleVerifyPassword(reqItem.id, 'reject')}
                          className="rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          Tolak
                        </button>
                        <button
                          type="button"
                          disabled={verifyingId === reqItem.id || bulkVerifying}
                          onClick={() => void handleVerifyPassword(reqItem.id, 'approve')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {verifyingId === reqItem.id ? 'Memproses...' : 'Verifikasi Password'}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <Pagination
              meta={reqPagination}
              loading={reqLoading}
              limitOptions={[5, 10, 25, 50]}
              onPageChange={setReqPage}
              onLimitChange={(nextLimit) => {
                setReqLimit(nextLimit);
                setReqPage(1);
              }}
            />
          </div>
        </section>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama siswa, username, NIS, atau Nomor RFID..."
            className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <select
          value={filterClassId}
          onChange={(e) => setFilterClassId(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
        >
          <option value="">Semua Kelas</option>
          {classes.map((cls) => (
            <option key={cls.id} value={cls.id}>
              {cls.class_name}
            </option>
          ))}
        </select>
        <select
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none"
        >
          <option value="">Semua Status</option>
          <option value="active">Siswa Aktif</option>
          <option value="inactive">Siswa Nonaktif</option>
          {isAdmin && <option value="pending_password">Menunggu Verifikasi Password</option>}
        </select>
      </div>

      {error && !modalOpen && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Admin Bulk Action Bar */}
      {isAdmin && selectedIds.size > 0 && (
        <div className="rounded-xl border border-rose-200 bg-gradient-to-r from-rose-50 via-white to-amber-50/50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs font-semibold text-slate-800">
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-rose-600 px-2 text-xs font-bold text-white tabular-nums">
              {selectedIds.size}
            </span>
            <span>siswa dipilih untuk aksi masal</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap"
            >
              Batal Pilih
            </button>
            <button
              type="button"
              onClick={() => openBulkStatusModal('selected', true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap"
            >
              <Power className="h-3.5 w-3.5 shrink-0" />
              <span>Aktifkan ({selectedIds.size})</span>
            </button>
            <button
              type="button"
              onClick={() => openBulkStatusModal('selected', false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-600 hover:bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap"
            >
              <Power className="h-3.5 w-3.5 shrink-0" />
              <span>Nonaktifkan ({selectedIds.size})</span>
            </button>
            <button
              type="button"
              onClick={() => setBulkDeleteConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>Hapus Masal ({selectedIds.size} Siswa)</span>
            </button>
          </div>
        </div>
      )}

      {/* Students Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-semibold text-slate-500">
                {isAdmin && (
                  <th className="py-3 px-3 w-10 text-center">
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      disabled={loading || students.length === 0}
                      aria-label="Pilih semua siswa di halaman ini"
                      className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                    />
                  </th>
                )}
                <th className="py-3 px-3 w-12 text-center">No</th>
                <th className="py-3 px-4">NIS / NISN</th>
                <th className="py-3 px-4">Nama Lengkap</th>
                <th className="py-3 px-4">L/P</th>
                <th className="py-3 px-4">Kelas</th>
                <th className="py-3 px-4">Akun Login (Username & Password)</th>
                <th className="py-3 px-4">Kartu / Nomor RFID</th>
                <th className="py-3 px-4">Status</th>
                {canEditStudent && <th className="py-3 px-4 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {loading ? (
                <TableSkeletonRows
                  rows={limit > 10 ? 10 : 6}
                  columns={(canEditStudent ? 9 : 8) + (isAdmin ? 1 : 0)}
                />
              ) : students.length === 0 ? (
                <tr>
                  <td
                    colSpan={(canEditStudent ? 9 : 8) + (isAdmin ? 1 : 0)}
                    className="py-12 text-center"
                  >
                    <Users className="h-7 w-7 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-semibold text-slate-700">Belum ada data siswa yang sesuai</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {canEditStudent
                        ? 'Tambahkan siswa baru atau ubah kata kunci pencarian Anda.'
                        : 'Ubah kata kunci pencarian atau filter kelas Anda.'}
                    </p>
                  </td>
                </tr>
              ) : (
                students.map((stu, idx) => {
                  const active = stu.is_active !== false;
                  const rowNum = (pagination.page - 1) * pagination.limit + idx + 1;
                  const isSelected = selectedIds.has(stu.id);
                  return (
                    <tr
                      key={stu.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isSelected ? 'bg-sky-50/55' : !active ? 'bg-slate-50/50 opacity-75' : ''
                      }`}
                    >
                      {isAdmin && (
                        <td className="py-3 px-3 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectStudent(stu.id)}
                            aria-label={`Pilih ${stu.full_name}`}
                            className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500 cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="py-3 px-3 text-center font-mono text-xs font-semibold text-slate-400 tabular-nums whitespace-nowrap">
                        {rowNum}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {stu.nisn}
                      </td>
                      <td className="py-3 px-4 font-semibold text-slate-900">{stu.full_name}</td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-600 whitespace-nowrap">
                        {stu.gender === 'P' ? 'Perempuan' : 'Laki-laki'}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{stu.class_name}</td>
                      <td className="py-3 px-4">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-800">
                            <User className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                            <span>{stu.username || stu.nisn}</span>
                          </div>
                          <div className="flex items-center gap-1 text-[11px] font-medium">
                            <KeyRound className="h-3 w-3 text-slate-400 shrink-0" />
                            {stu.has_pending_password ? (
                              <span className="text-amber-700">Menunggu verifikasi password</span>
                            ) : stu.has_custom_password ? (
                              <span className="text-emerald-700">Password kustom (terenkripsi)</span>
                            ) : (
                              <span className="text-slate-500">Password default (NISN)</span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums">
                        {stu.rfid_uid ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md bg-sky-50 border border-sky-200/80 px-2 py-0.5 text-sky-800">
                            <CreditCard className="h-3 w-3" />
                            {stu.rfid_uid}
                          </span>
                        ) : (
                          <span className="text-xs text-amber-700 font-sans font-medium">
                            Belum ada kartu
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="space-y-0.5 tabular-nums">
                          <span
                            className={`text-xs font-semibold ${
                              active ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            {active
                              ? 'Aktif'
                              : stu.deactivated_reason === 'auto_missed_card' ||
                                  stu.deactivated_reason === 'auto_password_expired'
                                ? 'Nonaktif (Otomatis)'
                                : 'Nonaktif'}
                          </span>
                          {!active && stu.deactivated_reason === 'auto_missed_card' && (
                            <div className="text-[11px] font-medium text-rose-600">
                              3/3 kartu ketinggalan
                            </div>
                          )}
                          {!active && stu.deactivated_reason === 'auto_password_expired' && (
                            <div className="text-[11px] font-medium text-rose-600">
                              Lewat batas waktu ganti password awal
                            </div>
                          )}
                          {active && (stu.missed_card_count ?? 0) > 0 && (
                            <div className="text-[11px] font-medium text-amber-700">
                              Ketinggalan kartu: {stu.missed_card_count}/3
                            </div>
                          )}
                          {stu.has_pending_password && (
                            <div className="text-[11px] font-semibold text-amber-700">
                              Menunggu verifikasi password
                            </div>
                          )}
                        </div>
                      </td>
                      {canEditStudent && (
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {isAdmin && stu.has_pending_password && (
                              <button
                                type="button"
                                disabled={verifyingId === stu.id}
                                onClick={() => void handleVerifyPassword(stu.id, 'approve')}
                                className="rounded-md border border-emerald-200 bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white inline-flex items-center gap-1 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                                title="Verifikasi ganti password siswa"
                              >
                                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                                <span>Verifikasi PW</span>
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                type="button"
                                disabled={togglingId === stu.id}
                                onClick={() => void handleToggleActive(stu)}
                                className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                                  active
                                    ? 'border-amber-200 bg-amber-50/70 text-amber-800 hover:bg-amber-100'
                                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100'
                                }`}
                                title={active ? 'Nonaktifkan siswa' : 'Aktifkan siswa'}
                              >
                                <Power className="h-3.5 w-3.5 shrink-0" />
                                <span>{togglingId === stu.id ? '...' : active ? 'Nonaktifkan' : 'Aktifkan'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openEdit(stu)}
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-sky-600 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                              title="Edit siswa & nomor RFID"
                            >
                              <Pencil className="h-3.5 w-3.5 shrink-0" />
                              <span>Edit</span>
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(stu)}
                                className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 shrink-0"
                                title="Hapus siswa"
                              >
                                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <Pagination
          meta={pagination}
          loading={loading}
          onPageChange={setPage}
          onLimitChange={(nextLimit) => {
            setLimit(nextLimit);
            setPage(1);
          }}
        />
      </div>

      {/* Add / Edit Student Modal with Auto-Focus RFID UID */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4">
          <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {editingStudent ? 'Edit Siswa & Kartu RFID' : 'Registrasi Siswa & Kartu RFID'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Kolom UID otomatis aktif untuk pembacaan USB RFID Reader.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {error && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              {/* Auto-focused RFID UID field */}
              <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-4">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-bold text-sky-900" htmlFor="rfid-uid-input">
                    1. Tempelkan Kartu ke USB Reader (RFID UID)
                  </label>
                  <button
                    type="button"
                    onClick={generateSampleUid}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-900"
                  >
                    <Sparkles className="h-3 w-3" />
                    Buat UID Acak
                  </button>
                </div>
                <div className="relative">
                  <CreditCard className="h-4 w-4 text-sky-600 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={rfidInputRef}
                    id="rfid-uid-input"
                    type="text"
                    value={rfidUid}
                    onChange={(e) => setRfidUid(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        nisnInputRef.current?.focus();
                      }
                    }}
                    placeholder="Siap membaca kartu RFID..."
                    className="w-full rounded-lg border border-sky-300 bg-white pl-9 pr-3 py-2 font-mono text-sm font-semibold text-slate-900 uppercase focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-sky-800/80">
                  Setelah kartu ditempel, kode UID masuk otomatis dan kursor lanjut ke kolom NISN.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-nisn">
                    2. NISN
                  </label>
                  <input
                    ref={nisnInputRef}
                    id="student-nisn"
                    type="text"
                    required
                    value={nisn}
                    onChange={(e) => setNisn(e.target.value)}
                    placeholder="0081234567"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-class">
                    Kelas
                  </label>
                  <select
                    id="student-class"
                    value={classId}
                    onChange={(e) => setClassId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  >
                    <option value="">-- Pilih Kelas --</option>
                    {classes.map((cls) => (
                      <option key={cls.id} value={cls.id}>
                        {cls.class_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-name">
                    3. Nama Lengkap Siswa
                  </label>
                  <input
                    id="student-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nama lengkap sesuai absen"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="student-gender">
                    Jenis Kelamin
                  </label>
                  <select
                    id="student-gender"
                    value={gender}
                    onChange={(e) => setGender(e.target.value === 'P' ? 'P' : 'L')}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                  >
                    <option value="L">Laki-laki</option>
                    <option value="P">Perempuan</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5" htmlFor="parent-phone">
                  No. HP / WhatsApp Orang Tua
                </label>
                <input
                  id="parent-phone"
                  type="text"
                  value={parentPhone}
                  onChange={(e) => setParentPhone(e.target.value)}
                  placeholder="081234567890"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-500 focus:outline-none"
                />
              </div>

              {isAdmin && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Lock className="h-4 w-4 text-sky-600 shrink-0" />
                      <div>
                        <div className="text-xs font-bold text-slate-900">
                          Akun Login Portal Siswa (Username & Password)
                        </div>
                        <p className="text-[11px] text-slate-500">
                          Password selalu disimpan dalam bentuk hash terenkripsi dan tidak pernah ditampilkan sebagai teks biasa.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1" htmlFor="student-username">
                        Username Login
                      </label>
                      <input
                        id="student-username"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder={nisn.trim() || 'Otomatis sama dengan NISN'}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-500 focus:outline-none"
                      />
                      <p className="mt-1 text-[10.5px] text-slate-500">
                        Kosongkan agar otomatis memakai NISN. Huruf, angka, titik, _ atau -.
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1" htmlFor="student-password">
                        {editingStudent ? 'Atur Password Baru (Opsional)' : 'Password Awal (Opsional)'}
                      </label>
                      <div className="relative">
                        <input
                          id="student-password"
                          type={showStudentPassword ? 'text' : 'password'}
                          value={studentPassword}
                          disabled={resetPasswordToDefault}
                          onChange={(e) => {
                            setStudentPassword(e.target.value);
                            if (e.target.value.length > 0) setResetPasswordToDefault(false);
                          }}
                          placeholder={
                            editingStudent
                              ? 'Biarkan kosong jika tetap'
                              : 'Kosong = default NISN'
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white pl-3 pr-9 py-2 text-xs text-slate-900 disabled:bg-slate-100 disabled:text-slate-400 focus:border-sky-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowStudentPassword((prev) => !prev)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                          aria-label={showStudentPassword ? 'Sembunyikan password' : 'Lihat password'}
                        >
                          {showStudentPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                      <p className="mt-1 text-[10.5px] text-slate-500">
                        {editingStudent?.has_custom_password
                          ? 'Saat ini: Password kustom aktif.'
                          : 'Saat ini: Password default (NISN).'}
                      </p>
                    </div>
                  </div>

                  {studentPassword.length > 0 && (
                    <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px]">
                      <span className={passwordChecks.minLen ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                        {passwordChecks.minLen ? '✓' : '•'} Minimal 8 karakter
                      </span>
                      <span className={passwordChecks.hasUpper ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                        {passwordChecks.hasUpper ? '✓' : '•'} 1 huruf besar (A-Z)
                      </span>
                      <span className={passwordChecks.hasDigit ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                        {passwordChecks.hasDigit ? '✓' : '•'} 1 angka (0-9)
                      </span>
                      <span className={passwordChecks.hasSymbol ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                        {passwordChecks.hasSymbol ? '✓' : '•'} 1 simbol (!@#$...)
                      </span>
                    </div>
                  )}

                  {editingStudent && (editingStudent.has_custom_password || editingStudent.has_pending_password) && (
                    <label className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 cursor-pointer select-none">
                      <div className="flex items-center gap-2 text-[11.5px] font-semibold text-amber-900">
                        <RotateCcw className="h-3.5 w-3.5 text-amber-700 shrink-0" />
                        <span>Reset password siswa ke default (NISN)</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={resetPasswordToDefault}
                        onChange={(e) => {
                          setResetPasswordToDefault(e.target.checked);
                          if (e.target.checked) setStudentPassword('');
                        }}
                        className="h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                      />
                    </label>
                  )}
                </div>
              )}

              {isAdmin && editingStudent && (
                <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 cursor-pointer select-none">
                  <div>
                    <div className="text-xs font-bold text-slate-900">Status Keaktifan Siswa</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {editingStudent.deactivated_reason === 'auto_missed_card'
                        ? 'Siswa dinonaktifkan otomatis karena 3x kartu ketinggalan. Mengaktifkan kembali akan mereset hitungan ke 0/3.'
                        : editingStudent.deactivated_reason === 'auto_password_expired'
                          ? 'Siswa dinonaktifkan otomatis karena melewati batas waktu penggantian password awal. Mengaktifkan kembali akan membuka ulang masa tenggang sesuai pengaturan Admin.'
                          : 'Siswa nonaktif tidak dapat tap kartu RFID maupun login ke portal siswa.'}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                </label>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-600 hover:to-indigo-700 disabled:opacity-60 px-4 py-2 text-xs font-semibold text-white shadow-xs whitespace-nowrap"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Siswa'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Data Siswa?"
        description={`Siswa "${deleteTarget?.full_name || ''}" beserta seluruh riwayat absensinya akan dihapus permanen.`}
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />

      <ConfirmModal
        open={bulkDeleteConfirmOpen}
        title={`Hapus Masal ${selectedIds.size} Data Siswa?`}
        description={
          selectedSampleNames.length > 0
            ? `Sebanyak ${selectedIds.size} siswa (${selectedSampleNames.join(', ')}${selectedIds.size > selectedSampleNames.length ? ', dan lainnya' : ''}) beserta seluruh riwayat absensinya akan dihapus permanen dari aplikasi dan Supabase.`
            : `Sebanyak ${selectedIds.size} siswa beserta seluruh riwayat absensinya akan dihapus permanen dari aplikasi dan Supabase.`
        }
        confirmLabel={`Hapus ${selectedIds.size} Siswa`}
        loading={bulkDeleting}
        onCancel={() => setBulkDeleteConfirmOpen(false)}
        onConfirm={() => void confirmBulkDelete()}
      />

      <ConfirmModal
        open={verifyAllConfirmOpen}
        tone="warning"
        title={`Verifikasi Semua (${totalPendingRequests}) Password Siswa?`}
        description={`Sebanyak ${totalPendingRequests} pengajuan perubahan password siswa yang masih menunggu akan langsung disetujui secara otomatis dan siswa dapat segera login menggunakan password barunya.`}
        confirmLabel={`Verifikasi Semua (${totalPendingRequests})`}
        loadingLabel="Memverifikasi..."
        loading={bulkVerifying}
        onCancel={() => setVerifyAllConfirmOpen(false)}
        onConfirm={() => void handleVerifyAllPending()}
      />

      <ConfirmModal
        open={verifyAllReactConfirmOpen}
        tone="warning"
        title={`Verifikasi & Aktifkan Semua (${totalPendingReactivations}) Akun Siswa?`}
        description={`Sebanyak ${totalPendingReactivations} pengajuan pengaktifan akun siswa yang sedang menunggu akan langsung disetujui sehingga siswa dapat kembali melakukan absensi menggunakan kartu RFID.`}
        confirmLabel={`Aktifkan Semua (${totalPendingReactivations})`}
        loadingLabel="Mengaktifkan..."
        loading={bulkReactVerifying}
        onCancel={() => setVerifyAllReactConfirmOpen(false)}
        onConfirm={() => void handleVerifyAllReactivations()}
      />

      {bulkModalOpen && (
        <Suspense fallback={null}>
          <BulkImportStudentsModal
            open={bulkModalOpen}
            onClose={() => setBulkModalOpen(false)}
            onImported={(summaryMsg) => {
              setFeedback(summaryMsg);
              invalidateClassOptionsCache();
              void fetchClassOptions(true).then(setClasses);
              void loadData();
            }}
          />
        </Suspense>
      )}

      {bulkStatusModalOpen && (
        <Suspense fallback={null}>
          <BulkStudentStatusModal
            open={bulkStatusModalOpen}
            classes={classes}
            selectedStudents={selectedStudentItems}
            initialScope={bulkStatusInitialScope}
            initialTargetActive={bulkStatusInitialActive}
            onClose={() => setBulkStatusModalOpen(false)}
            onCompleted={({ updated, isActive: nextActive, scopeLabel }) => {
              setSelectedIds(new Set());
              setFeedback(
                nextActive
                  ? `${updated} siswa (${scopeLabel}) berhasil diaktifkan secara masal di database.`
                  : `${updated} siswa (${scopeLabel}) berhasil dinonaktifkan secara masal di database.`
              );
              void Promise.all([loadData(), loadReactivationRequests()]);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
