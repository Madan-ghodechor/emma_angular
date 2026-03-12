import {
  CommonModule,
  CurrencyPipe,
  DatePipe,
  TitleCasePipe,
} from '@angular/common';
import { Component, ElementRef, ViewChild, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { jwtDecode } from 'jwt-decode';
import { map, Observable, startWith } from 'rxjs';
import intlTelInput from 'intl-tel-input';
import { parsePhoneNumber } from 'libphonenumber-js';
import { environment } from '../../environments/environment';
import { Api } from '../service/api';
import { LoggerService } from '../service/logger.service';
import { SharedFiltering } from '../service/shared-filtering';
import { State } from '../service/state';

type ExtendType = 'stay_extend' | 'room_upgrade' | 'both';
type RoomType = 'single' | 'double' | 'triple';

interface UpgradeGuest {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  organisation: string;
  phone?: string;
  gst?: string;
  is_primary_user: boolean;
  primary_user_email: string;
}

interface Company {
  _id: string;
  name: string;
  gst: string;
  address: string;
}

interface UpgradeTokenPayload {
  type?: string;
  data?: {
    bookingId?: string;
    bulkRefId?: string;
    roomId?: string;
    roomType?: RoomType;
    currentCheckIn?: string;
    currentCheckOut?: string;
    paymentId?: string;
    paymentIds?: string[];
    extension?: {
      passcode?: string;
      whatToExtend?: ExtendType;
      roomType?: RoomType;
      checkIn?: string;
      checkOut?: string;
    };
    pricing?: {
      currentStayNights?: number;
      updatedStayNights?: number;
      currentTotalAmount?: number;
      updatedTotalAmount?: number;
      extraPayableAmount?: number;
    };
    attendee?: {
      id?: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      organisation?: string;
      gst?: string;
    };
    attendees?: UpgradeGuest[];
  };
  iat?: number;
  exp?: number;
}

@Component({
  selector: 'app-upgrade-token-view',
  imports: [
    CommonModule,
    TitleCasePipe,
    DatePipe,
    CurrencyPipe,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatSnackBarModule,
    MatFormFieldModule,
    MatInputModule,
    MatAutocompleteModule,
    ReactiveFormsModule,
  ],
  templateUrl: './upgrade-token-view.html',
  styleUrl: './upgrade-token-view.scss',
})
export class UpgradeTokenView {
  private fb = inject(FormBuilder);
  private readonly emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  private readonly phonePattern = /^[0-9]{10,15}$/;
  private iti: any;
  private pendingPhoneNumber = '';
  private phoneInput?: ElementRef<HTMLInputElement>;

  @ViewChild('phoneInput')
  set phoneInputRef(value: ElementRef<HTMLInputElement> | undefined) {
    this.phoneInput = value;

    if (!value) {
      this.destroyPhoneInput();
      return;
    }

    this.initializePhoneInput(value.nativeElement);
  }

  token = '';
  decoded = signal<UpgradeTokenPayload | null>(null);
  error = signal('');
  extraGuests = signal<UpgradeGuest[]>([]);
  paymentState = signal<'idle' | 'processing' | 'success' | 'failed'>('idle');
  editingGuestIndex = signal<number | null>(null);
  filteredOptions!: Observable<Company[]>;
  readonly gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
  private systemEmails = new Set<string>();
  private systemPhones = new Set<string>();

  guestForm = this.fb.group({
    id: [''],
    firstName: ['', [Validators.required, Validators.minLength(2)]],
    lastName: ['', [Validators.required, Validators.minLength(2)]],
    organisation: ['', [Validators.required, Validators.minLength(2)]],
    gst: ['', [Validators.pattern(this.gstPattern)]],
    email: ['', [Validators.required, Validators.pattern(this.emailPattern)]],
    phone: ['', [Validators.required, Validators.pattern(this.phonePattern)]],
  });

  mode = computed<ExtendType>(() => {
    const value = this.decoded()?.data?.extension?.whatToExtend;
    if (value === 'room_upgrade' || value === 'both') {
      return value;
    }
    return 'stay_extend';
  });

  attendeeName = computed(() => {
    const attendee = this.decoded()?.data?.attendee;
    return [attendee?.firstName, attendee?.lastName].filter(Boolean).join(' ');
  });

  currentRoomType = computed<RoomType | ''>(() => this.decoded()?.data?.roomType ?? '');
  targetRoomType = computed<RoomType | ''>(() => {
    if (this.mode() === 'stay_extend') {
      return this.currentRoomType();
    }
    return this.decoded()?.data?.extension?.roomType ?? '';
  });

  requiredExtraGuests = computed(() => {
    if (this.mode() === 'stay_extend') {
      return 0;
    }

    const capacities: Record<RoomType, number> = {
      single: 1,
      double: 2,
      triple: 3,
    };

    const current = this.currentRoomType();
    const next = this.targetRoomType();

    if (!current || !next) {
      return 0;
    }

    return Math.max(0, capacities[next] - capacities[current]);
  });

  remainingGuests = computed(() =>
    Math.max(0, this.requiredExtraGuests() - this.extraGuests().length)
  );

  canPay = computed(() => {
    if (this.error() || !this.decoded()) {
      return false;
    }

    return this.remainingGuests() === 0 && this.extraPayableAmount() > 0;
  });

  extraPayableAmount = computed(
    () => this.decoded()?.data?.pricing?.extraPayableAmount ?? 0
  );

  constructor(
    private route: ActivatedRoute,
    private api: Api,
    private snackBar: MatSnackBar,
    private router: Router,
    private logger: LoggerService,
    private stateService: State,
    public sharedFiltering: SharedFiltering
  ) { }

  ngOnDestroy(): void {
    this.destroyPhoneInput();
  }

  ngOnInit(): void {
    this.api
      .getUsers()
      .pipe(
        map((res: any) =>
          (res.data || []).map((user: any) => ({
            email: (user.email || '').toLowerCase().trim(),
            phone: (user.phone || '').trim(),
          }))
        )
      )
      .subscribe((users: any[]) => {
        this.systemEmails = new Set(users.map((user) => user.email).filter(Boolean));
        this.systemPhones = new Set(users.map((user) => user.phone).filter(Boolean));
        this.refreshDuplicateSets(this.editingGuestIndex() ?? undefined);
      });

    this.api
      .getCompanies()
      .pipe(
        map((res: any) => res.data.map((comp: any) => ({ id: comp._id, name: comp.name, gst: comp.gst })))
      )
      .subscribe((companies: any) => {
        this.sharedFiltering.companies = companies;
      });

    this.filteredOptions = this.guestForm.get('organisation')!.valueChanges.pipe(
      startWith(''),
      map((value) => this.sharedFiltering.filterCompanies(value as any))
    );

    this.guestForm.get('email')!.valueChanges.subscribe((value) => {
      if (!value) return;

      const normalized = value.toLowerCase().trim();
      const exists = this.stateService.emailSet().has(normalized);

      if (exists) {
        this.guestForm.get('email')!.setErrors({ ...this.guestForm.get('email')!.errors, duplicate: true });
      } else {
        this.clearControlError('email', 'duplicate');
      }
    });

    this.guestForm.get('phone')!.valueChanges.subscribe((value) => {
      if (!value) return;

      const fullNumber = this.getFullPhoneNumber();
      const exists = fullNumber ? this.stateService.phoneSet().has(fullNumber) : false;

      if (exists) {
        this.guestForm.get('phone')!.setErrors({ ...this.guestForm.get('phone')!.errors, duplicate: true });
      } else {
        this.clearControlError('phone', 'duplicate');
      }
    });

    this.route.paramMap.subscribe((params) => {
      const token = params.get('token') ?? '';
      this.token = token;
      this.extraGuests.set([]);
      this.editingGuestIndex.set(null);
      this.resetGuestForm();
      this.paymentState.set('idle');

      if (!token) {
        this.decoded.set(null);
        this.error.set('Token is missing from the URL.');
        return;
      }

      try {
        const payload = jwtDecode<UpgradeTokenPayload>(token);
        this.decoded.set(payload);
        this.error.set('');
      } catch {
        this.decoded.set(null);
        this.error.set('Token could not be decoded.');
      }
    });
  }

  startAddGuest(): void {
    this.editingGuestIndex.set(null);
    this.resetGuestForm();
    this.refreshDuplicateSets();
  }

  editGuest(attendee: UpgradeGuest, index: number): void {
    this.editingGuestIndex.set(index);
    this.refreshDuplicateSets(index);
    this.guestForm.patchValue({
      id: attendee.id,
      firstName: attendee.firstName,
      lastName: attendee.lastName,
      organisation: attendee.organisation,
      gst: attendee.gst || '',
      email: attendee.email,
      phone: '',
    });
    this.pendingPhoneNumber = attendee.phone || '';
    this.applyPendingPhoneNumber();
    this.guestForm.get('email')?.markAsTouched();
    this.guestForm.get('phone')?.markAsTouched();
  }

  saveGuest(): void {
    this.refreshDuplicateSets(this.editingGuestIndex() ?? undefined);

    if (this.guestForm.invalid) {
      this.guestForm.markAllAsTouched();
      return;
    }

    const formValue = this.guestForm.getRawValue();
    const organisationValue: any = formValue.organisation;
    const organisation =
      typeof organisationValue === 'object'
        ? organisationValue?.name || ''
        : organisationValue || '';

    const primaryEmail = this.decoded()?.data?.attendee?.email || '';
    const guest: UpgradeGuest = {
      id: formValue.id || this.stateService.generateUUID(),
      firstName: formValue.firstName || '',
      lastName: formValue.lastName || '',
      organisation,
      gst: formValue.gst || '',
      email: (formValue.email || '').toLowerCase().trim(),
      phone: this.getFullPhoneNumber() || (formValue.phone || '').trim(),
      is_primary_user: false,
      primary_user_email: primaryEmail,
    };

    const editingIndex = this.editingGuestIndex();
    if (editingIndex !== null) {
      this.extraGuests.update((guests) =>
        guests.map((item, index) => (index === editingIndex ? guest : item))
      );
    } else if (this.extraGuests().length < this.requiredExtraGuests()) {
      this.extraGuests.update((guests) => [...guests, guest]);
    }

    this.refreshDuplicateSets();
    this.resetGuestForm();
    this.editingGuestIndex.set(null);
  }

  cancelGuestEdit(): void {
    this.editingGuestIndex.set(null);
    this.resetGuestForm();
    this.refreshDuplicateSets();
  }

  removeGuest(index: number): void {
    this.extraGuests.update((guests) => guests.filter((_, guestIndex) => guestIndex !== index));
    this.refreshDuplicateSets();
  }

  displayCompany(company: Company): string {
    return company ? company.name : '';
  }

  setGst(event: any): void {
    const company = event.option.value;
    this.guestForm.get('gst')?.setValue(company.gst);
  }

  private refreshDuplicateSets(skipIndex?: number): void {
    const existingEmails = new Set<string>();
    const existingPhones = new Set<string>();
    const primary = this.decoded()?.data?.attendee;

    this.systemEmails.forEach((email) => existingEmails.add(email));
    this.systemPhones.forEach((phone) => existingPhones.add(phone));

    if (primary?.email) {
      existingEmails.add(primary.email.toLowerCase());
    }
    if (primary?.phone) {
      existingPhones.add(primary.phone.trim());
    }

    this.extraGuests().forEach((guest, guestIndex) => {
      if (guestIndex === skipIndex) {
        return;
      }
      if (guest.email) {
        existingEmails.add(guest.email.toLowerCase());
      }
      if (guest.phone) {
        existingPhones.add(guest.phone);
      }
    });

    this.stateService.emailSet.set(existingEmails);
    this.stateService.phoneSet.set(existingPhones);
  }

  pay(): void {
    if (!this.canPay()) {
      return;
    }

    const amount = this.extraPayableAmount();
    this.paymentState.set('processing');

    this.api
      .createOrder(amount)
      .pipe(map((order: any) => order.data))
      .subscribe({
        next: (order) => {
          if (!order?.id) {
            this.paymentState.set('failed');
            this.logger.error('Invalid order object', order);
            return;
          }

          this.openRazorpay(order, this.createPaymentPayload(amount));
        },
        error: (err) => {
          this.paymentState.set('failed');
          this.logger.error('Order creation failed', err);
        },
      });
  }

  private openRazorpay(order: any, payload: any): void {
    const options = {
      key: environment.razorpayKey,
      amount: order.amount,
      currency: 'INR',
      name: 'COTRAV',
      description: 'Upgrade Payment',
      order_id: order.id,
      method: {
        netbanking: true,
        card: true,
        upi: true,
        wallet: true,
        emi: false,
      },
      image:
        'https://play-lh.googleusercontent.com/-Gg0VKCGTW25SSQaFSh8ih6iKCbQs2myvuJCUzO1Rpd1lzeRpDmCFNpSzmddQ_QYgIo=w600-h300-pc0xffffff-pd',
      handler: (response: any) => {
        this.api.verifyPayment(response).subscribe({
          next: () => this.afterPaymentSuccess(response, payload),
          error: () => this.afterPaymentFailed(response, payload, order),
        });
      },
      modal: {
        ondismiss: () => {
          this.paymentState.set('idle');
          this.logger.log('Payment popup closed');
        },
      },
      theme: {
        color: '#1976d2',
      },
    };

    const razorpay = new (window as any).Razorpay(options);

    razorpay.on('payment.failed', (response: any) => {
      this.afterPaymentFailed(response.error, payload, order);
    });

    razorpay.open();
  }

  private afterPaymentSuccess(razorpayRes: any, prevData: any): void {
    const payload = {
      ...razorpayRes,
      ...prevData,
    };

    this.api.recordRemainingPaymentSuccess(payload).subscribe({
      next: (res: any) => {
        this.paymentState.set('success');
        this.snackBar.open('Payment completed successfully.', 'Close', {
          duration: 3000,
        });

        const bulkRefId = res?.data?.bulkRefId || this.decoded()?.data?.bulkRefId;
        if (bulkRefId) {
          this.router.navigate([`/payment-success/${bulkRefId}`]);
        }
      },
      error: (err) => {
        this.paymentState.set('failed');
        this.logger.error('Payment success recording failed', err);
      },
    });
  }

  private afterPaymentFailed(error: any, payload: any, order: any): void {
    this.paymentState.set('failed');
    this.api.recordFailedPayment({ error, ...payload, order }).subscribe({
      next: (res: any) => this.logger.log(res),
      error: (err) => this.logger.error('Payment failure recording failed', err),
    });
  }

  private createPaymentPayload(amount: number) {
    const payload = this.decoded();

    return {
      token: this.token,
      type: payload?.type,
      amount,
      bulkRefId: payload?.data?.bulkRefId,
      bookingId: payload?.data?.bookingId,
      roomId: payload?.data?.roomId,
      paymentId: payload?.data?.paymentId,
      paymentIds: payload?.data?.paymentIds,
      attendee: payload?.data?.attendee,
      extraGuests: this.extraGuests(),
      extension: payload?.data?.extension,
      pricing: payload?.data?.pricing,
      userData: this.buildUpdatedUserData(),
    };
  }

  private buildUpdatedUserData() {
    const payload = this.decoded()?.data;
    if (!payload) {
      return [];
    }

    const existingAttendees = payload?.attendees ?? [];

    if (!payload.attendee && existingAttendees.length === 0) {
      return [];
    }

    return [
      {
        roomId: payload.roomId || 'upgrade-room',
        roomtype: this.targetRoomType() || payload.roomType || 'single',
        checkIn: payload.extension?.checkIn || null,
        checkOut: payload.extension?.checkOut || null,
        attendees: [...existingAttendees, ...this.extraGuests()],
      },
    ];
  }

  private resetGuestForm(): void {
    this.pendingPhoneNumber = '';
    this.guestForm.reset({
      id: '',
      firstName: '',
      lastName: '',
      organisation: '',
      gst: '',
      email: '',
      phone: '',
    });

    if (this.phoneInput?.nativeElement) {
      this.phoneInput.nativeElement.value = '';
    }

    if (this.iti) {
      this.iti.setCountry('in');
    }
  }

  private clearControlError(controlName: 'email' | 'phone', errorKey: string): void {
    const control = this.guestForm.get(controlName);
    const errors = control?.errors;

    if (!control || !errors?.[errorKey]) {
      return;
    }

    delete errors[errorKey];
    control.setErrors(Object.keys(errors).length ? errors : null);
  }

  private initializePhoneInput(input: HTMLInputElement): void {
    this.destroyPhoneInput();

    this.iti = intlTelInput(input, {
      initialCountry: 'in',
      separateDialCode: true,
      allowDropdown: true,
      countrySearch: false
    });

    input.addEventListener('countrychange', this.onCountryChange);
    this.applyPendingPhoneNumber();
  }

  private destroyPhoneInput(): void {
    if (this.phoneInput?.nativeElement) {
      this.phoneInput.nativeElement.removeEventListener('countrychange', this.onCountryChange);
    }

    if (this.iti) {
      this.iti.destroy();
      this.iti = null;
    }
  }

  private readonly onCountryChange = () => {
    this.guestForm.patchValue({ phone: '' });
  };

  private applyPendingPhoneNumber(): void {
    if (!this.iti || !this.pendingPhoneNumber) {
      return;
    }

    try {
      const phoneNumber = parsePhoneNumber(this.pendingPhoneNumber);
      this.iti.setNumber(phoneNumber.number);
      this.guestForm.patchValue({ phone: phoneNumber.nationalNumber }, { emitEvent: false });
    } catch {
      this.guestForm.patchValue({ phone: '' }, { emitEvent: false });
    }
  }

  private getFullPhoneNumber(): string {
    if (!this.iti || !this.phoneInput?.nativeElement?.value) {
      return '';
    }

    const country = this.iti.getSelectedCountryData();
    return `+${country.dialCode}${this.phoneInput.nativeElement.value}`;
  }

  formatStay(text: string) {
    return text
      .replace(/_/g, ' ')
      .replace(/\b\w/g, char => char.toUpperCase());
  }
}
