import { Routes } from '@angular/router';
import { dockGuard, roleGuard } from '../auth/role.guard';
import { DockList } from './dock-list';
import { DockStats } from './dock-stats';
import { DockLocation } from './dock-location';
import { DockWork } from './dock-work';

export const DOCK_ROUTES: Routes = [
  { path: '', component: DockList, title: 'Docks' },
  {
    path: ':locationId/routes/:routeId',
    component: DockWork,
    canActivate: [dockGuard],
    title: 'Dock work',
  },
  {
    path: ':locationId/stats',
    component: DockStats,
    canActivate: [dockGuard, roleGuard('SYS_ADMIN', 'ADMIN', 'DOCK_MANAGER')],
    title: 'Dock statistics',
  },
  { path: ':locationId', component: DockLocation, canActivate: [dockGuard], title: 'Dock' },
];
