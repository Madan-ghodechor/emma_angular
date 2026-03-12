import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { Login } from './login/login';
import { Dashboard } from './dashboard/dashboard';
import { authGuard } from './auth-guard';
import { Extension } from './extension/extension';

const routes: Routes = [
  {
    path: '', component: Login,
  },
  {
    path: 'dashbord', component: Dashboard, canActivate: [authGuard]
  },
  {
    path: 'extension', component: Extension, canActivate: [authGuard]
  }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class AdminRoutingModule { }
