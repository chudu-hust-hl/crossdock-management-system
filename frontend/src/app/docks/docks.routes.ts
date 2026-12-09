import { Routes } from '@angular/router';
import { DockList } from './dock-list';
import { DockLocation } from './dock-location';
import { DockWork } from './dock-work';

export const DOCK_ROUTES: Routes = [
  { path: '', component: DockList, title: 'Docks' },
  { path: ':locationId/routes/:routeId', component: DockWork, title: 'Dock work' },
  { path: ':locationId', component: DockLocation, title: 'Dock' },
];
