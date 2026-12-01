import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Plus, Trash2, Upload } from 'lucide-react';
import { db, getMeta } from '../lib/db';
import { errMsg, supabase } from '../lib/supabase';
import { useAsync, useOnline } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { fmtDateTime, money, uid } from '../lib/format';
import { PAY_LABEL, type Drug, type PayMethod, type Role } from '../lib/types';
import { Badge, Button, Card, Confirm, Drawer, Empty, ErrorBox, Field, Input, Modal, PageHeader, SearchInput, Select, Spinner, Table, Td, Textarea } from '../components/ui';
import { useToast } from '../components/toast';
import { PaystackModal } from '../components/PaystackModal';
import { FileViewer } from '../components/FileViewer';
import { runOrQueue } from '../lib/outbox';

export const ORDER_STATUS: Record<string, { label: string; tone: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'brand' }> = {
  placed: { label: 'Placed', tone: 'info' },
  payment_confirmed: { label: 'Payment confirmed', tone: 'info' },
  pharmacist_approved: { label: 'Pharmacist approved', tone: 'info' },
  allocated: { label: 'Stock reserved', tone: 'brand' },
  packed: { label: 'Packed', tone: 'brand' },
  dispatched: { label: 'Out for delivery', tone: 'warn' },
  delivered: { label: 'Delivered', tone: 'ok' },
  failed_delivery: { label: 'Delivery failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  retur¶»§q«^