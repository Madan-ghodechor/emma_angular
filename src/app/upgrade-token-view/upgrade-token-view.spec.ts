import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { of } from 'rxjs';

import { UpgradeTokenView } from './upgrade-token-view';
import { Api } from '../service/api';
import { LoggerService } from '../service/logger.service';
import { State } from '../service/state';

describe('UpgradeTokenView', () => {
  let component: UpgradeTokenView;
  let fixture: ComponentFixture<UpgradeTokenView>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [UpgradeTokenView],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(
              convertToParamMap({
                token:
                  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
                  'eyJ0eXBlIjoicmVtYWluaW5nLXBheW1lbnQiLCJkYXRhIjp7ImV4dGVuc2lvbiI6eyJ3aGF0VG9FeHRlbmQiOiJzdGF5X2V4dGVuZCJ9fX0.' +
                  'signature',
              })
            ),
          },
        },
        {
          provide: Api,
          useValue: {
            createOrder: () => of({ data: { id: 'order_1', amount: 1000 } }),
            verifyPayment: () => of({ status: 'success' }),
            recordPaymentSuccess: () => of({ data: { bulkRefId: 'SF2600001' } }),
            recordFailedPayment: () => of({}),
          },
        },
        {
          provide: MatSnackBar,
          useValue: {
            open: () => undefined,
          },
        },
        {
          provide: Router,
          useValue: {
            navigate: () => Promise.resolve(true),
          },
        },
        LoggerService,
        State,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(UpgradeTokenView);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
