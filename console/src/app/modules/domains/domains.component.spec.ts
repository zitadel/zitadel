import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { Domain } from 'src/app/proto/generated/zitadel/org_pb';
import { BreadcrumbService } from 'src/app/services/breadcrumb.service';
import { ManagementService } from 'src/app/services/mgmt.service';
import { ToastService } from 'src/app/services/toast.service';

import { AddDomainDialogComponent } from './add-domain-dialog/add-domain-dialog.component';
import { DomainsComponent } from './domains.component';

describe('OrgDomainsComponent', () => {
  let component: DomainsComponent;
  let fixture: ComponentFixture<DomainsComponent>;
  let mgmtService: jasmine.SpyObj<ManagementService>;
  let dialog: jasmine.SpyObj<MatDialog>;

  beforeEach(async () => {
    mgmtService = jasmine.createSpyObj<ManagementService>('ManagementService', [
      'getDomainPolicy',
      'listOrgDomains',
      'addOrgDomain',
    ]);
    mgmtService.getDomainPolicy.and.resolveTo({ policy: { validateOrgDomains: true } } as any);
    mgmtService.listOrgDomains.and.resolveTo({ resultList: [] } as any);
    mgmtService.addOrgDomain.and.resolveTo({} as any);
    dialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);

    await TestBed.configureTestingModule({
      declarations: [DomainsComponent],
      providers: [
        { provide: ManagementService, useValue: mgmtService },
        { provide: MatDialog, useValue: dialog },
        { provide: ToastService, useValue: jasmine.createSpyObj<ToastService>('ToastService', ['showInfo', 'showError']) },
        {
          provide: BreadcrumbService,
          useValue: jasmine.createSpyObj<BreadcrumbService>('BreadcrumbService', ['setBreadcrumb']),
        },
      ],
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(DomainsComponent);
    component = fixture.componentInstance;
    component.verifyOrgDomains = true;
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should offer to add verified domains only with the verify permission', () => {
    dialog.open.and.returnValue({ afterClosed: () => of(false) } as any);

    component.addNewDomain(true);
    expect(dialog.open).toHaveBeenCalledWith(
      AddDomainDialogComponent,
      jasmine.objectContaining({ data: { canAddVerified: true } }),
    );

    component.addNewDomain(false);
    expect(dialog.open).toHaveBeenCalledWith(
      AddDomainDialogComponent,
      jasmine.objectContaining({ data: { canAddVerified: false } }),
    );
  });

  it('should add the domain as verified', () => {
    dialog.open.and.returnValue({ afterClosed: () => of({ domain: 'example.com', isVerified: true }) } as any);

    component.addNewDomain(true);
    expect(mgmtService.addOrgDomain).toHaveBeenCalledWith('example.com', true);
  });

  it('should mark a pending domain as verified', () => {
    dialog.open.and.returnValue({ afterClosed: () => of(true) } as any);
    const domain = new Domain();
    domain.setDomainName('example.com');

    component.markDomainAsVerified(domain.toObject());
    expect(mgmtService.addOrgDomain).toHaveBeenCalledWith('example.com', true);
  });
});
