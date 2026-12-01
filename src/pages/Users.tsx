import { useState } from 'react';
import { Ban, CheckCircle2, Copy, KeyRound, LogOut, Mail, Pencil, Trash2, UserPlus } from 'lucide-react';
import { callAdmin, errMsg, supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { ROLE_LABEL, type Role } from '../lib/types';
import { Badge, Button, Card, Confirm, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td } from '../components/ui';
import { useToast } from '../components/toast';
import { PasswordConfirm } from '../components/PasswordConfirm';
import { fmtDateTime } from '../lib/format';

const ASSIGNABLE = Object.keys(ROLE_LABEL) as Role[];

export default function Users() {
  const { profile, refreshProfile, sendReset } = useAuth();
  const toast = useToast();
  const [edit, setEdit] = useState<any | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetFor, setResetFor] = useState<any | null>(null);
  const [suspendFor, setSuspendFor] = useState<any | null>(null);
  const [deleteFor, setDeleteFor] = useState<any | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string; created: boolean; role?: Role } | null>(null);

  const users = useAsync(async () => {
    const [p, b, o] = await Promise.all([supabase.from('profiles').select('*').order('created_at'), supabase.from('branches').select('id,name,code').order('name'), supabase.rpc('admin_user_overview')]);
    if (p.error) throw p.error;
  ¶»§q«^