import { Routes } from '@angular/router';
import { BookingImport } from './booking-import';
import { ShipmentDetail } from './shipment-detail';
import { ShipmentList } from './shipment-list';

export const SHIPMENT_ROUTES: Routes = [
  { path: '', component: ShipmentList, title: 'Shipments' },
  { path: 'imports/:id', component: BookingImport, title: 'Booking import' },
  { path: ':id', component: ShipmentDetail, title: 'Shipment' },
];
