import { Routes } from '@angular/router';
import { roleGuard } from '../auth/role.guard';
import { BookingForm } from './booking-form';
import { BookingImport } from './booking-import';
import { ShipmentDetail } from './shipment-detail';
import { ShipmentList } from './shipment-list';

export const SHIPMENT_ROUTES: Routes = [
  { path: '', component: ShipmentList, title: 'Shipments' },
  {
    path: 'book',
    component: BookingForm,
    canActivate: [roleGuard('SYS_ADMIN', 'ADMIN')],
    title: 'Book a shipment',
  },
  { path: 'imports/:id', component: BookingImport, title: 'Booking import' },
  { path: ':id', component: ShipmentDetail, title: 'Shipment' },
];
