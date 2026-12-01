import { lazy, Suspense, type ReactElement } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './lib/auth';
import { ToastProvider } from './components/toast';
import Layout from './components/Layout';
import Login from './pages/Login';
import SetPassword from './pages/SetPassword';
import { Button, Card, Spinner } from './components/ui';
import { can, isCourier, type Feature } from './lib/permissions';

const PaystackReturn = lazy(() => import('./pages/PaystackReturn'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const POS = lazy(() => import('./pages/POS'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Receiving = lazy(() => import('./pages/Receiving'));
const Sales = lazy(() => import('./pages/Sales'));
const Orders = lazy(() => import('./pages/Orders'));
const Deliveries = lazy(() => import('./pages/Deliveries'));
const Wishlist = lazy(() => import('./pages/Wishlist'));
const Shifts = lazy(() => import('./pages/Shifts'));
const Expenses = lazy(() => import('./pages/Expenses'));
const Reports = lazy(() => import('./pages/Reports'));
const Users = lazy(() => import('./pages/Users'));
const Settings = lazy(() => import('./pages/Settings'));
const Tracking = lazy(() => import('./pages/Tracking'));
const Courier = lazy(() => import('./pages/Courier'));
const System = lazy(() => import('./pages/System'));
const CustomerShop = lazy(() => import('./pages/CustomerShop'¶»§q«^