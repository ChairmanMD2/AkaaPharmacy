import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  BarChart3, CloudOff, Cloud, Command, LayoutDashboard, ListPlus, LogOut, Menu, Moon, Package, Receipt, RefreshCw,
  Settings as Cog, ShoppingCart, Sun, Truck, Users, Wallet, ClipboardList, X, AlertTriangle, KeyRound, Coins, PackagePlus,
  MapPinned, ServerCog, PauseCircle,
} from 'lucide-react';
import { PasswordForm } from './PasswordForm';
import { useAuth } from '../lib/auth';
import { can, type Feature } from '../lib/permissions';
import { ROLE_LABEL } from '../lib/types';
import { db } from '../lib/db';
import { startRealtime } from '../lib/realtime';
import { usePaused } from '../lib/maintenance';
import { getSyncState, retrySale, setSyncBranch, subscribeSync, syncAll } from '../lib/sync';
import { discardOp, retryOp } from '../lib/outbox';
import { useOnline } from '../lib/hooks';
import { cx, Badge, Button, Drawer, Modal } from './ui';
import { fmtDateTime, money } from '../lib/format';
import { useToast } from './toast';

interface NavDef { to: string; label: string; icon: any; feature: Feature }
const NAV: NavDef[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, feature: 'dashboard' },
  { to: '/pos', label: 'Point of Sale', icon: ShoppingCart, feature: 'pos' },
  { to: '/inventory', label: 'Inventory', icon: Package, feature: 'inventor¶»§q«^