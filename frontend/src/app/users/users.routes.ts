import { Routes } from '@angular/router';
import { UserForm } from './user-form';
import { UserList } from './user-list';

export const USER_ROUTES: Routes = [
  { path: '', component: UserList, title: 'Users' },
  { path: 'new', component: UserForm, title: 'New user' },
  { path: ':id', component: UserForm, title: 'User' },
];
