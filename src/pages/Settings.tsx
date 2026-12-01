import { useState } from 'react';
import { db, getMeta } from '../lib/db';
import { errMsg, supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { pullSettings } from '../lib/sync';
import { Button, Card, ErrorBox, Field, Input, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/toast';
import { useLiveQuery } from 'dexie-react-hooks';
import { paystackConfigured } from '../lib/paystack';
import { policyFor } from '../lib/discount';

const KEYS: { key: string; label: string; hint?: string; number?: boolean }[] = [
  { key: 'business_name', label: 'Business name' },
  { key: 'business_address', label: 'Address (printed on receipts)' },
  { key: 'business_phone', label: 'Phone (printed on receipts)' },
  { key: 'currency_symbol', label: 'Currency symbol' },
  { key: 'default_delivery_fee', label: 'Default delivery fee', number: true },
  { key: 'bank_name', label: 'Customer bank transfer - bank name' },
  { key: 'bank_account_name', label: 'Customer bank transfer - account name' },
  { key: 'bank_account_number', label: 'Customer bank transfer - account number' },
  { key: 'expiry_warning_days', label: 'Expiry warning (days)', number: true },
  { key: 'receipt_footer', label: 'Receipt footer message' },
];

export default function Settings() {
  const toast = useToast();
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [pol, setPol] = useState<Reco¶»§q«^