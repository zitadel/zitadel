import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { UntypedFormBuilder } from '@angular/forms';
import { Router } from '@angular/router';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { BreadcrumbService } from 'src/app/services/breadcrumb.service';
import { LanguagesService } from 'src/app/services/languages.service';
import { NewMgmtService } from 'src/app/services/new-mgmt.service';
import { NewOrganizationService } from 'src/app/services/new-organization.service';
import { PasswordComplexityValidatorFactoryService } from 'src/app/services/password-complexity-validator-factory.service';
import { ToastService } from 'src/app/services/toast.service';

import { OrgCreateComponent } from './org-create.component';

describe('OrgCreateComponent', () => {
  let component: OrgCreateComponent;
  let setupOrg: jasmine.Spy;

  beforeEach(() => {
    setupOrg = jasmine.createSpy('setupOrg').and.resolveTo({});

    TestBed.configureTestingModule({
      providers: [
        OrgCreateComponent,
        UntypedFormBuilder,
        provideTanStackQuery(new QueryClient()),
        { provide: Router, useValue: jasmine.createSpyObj<Router>('Router', ['navigate']) },
        { provide: Location, useValue: jasmine.createSpyObj<Location>('Location', ['back']) },
        { provide: ToastService, useValue: jasmine.createSpyObj<ToastService>('ToastService', ['showError']) },
        { provide: NewMgmtService, useValue: {} },
        { provide: PasswordComplexityValidatorFactoryService, useValue: {} },
        { provide: LanguagesService, useValue: {} },
        {
          provide: NewOrganizationService,
          useValue: {
            setupOrgMutationOptions: () => ({ mutationFn: setupOrg }),
            addOrgMutationOptions: () => ({ mutationFn: jasmine.createSpy('addOrg') }),
          },
        },
        {
          provide: BreadcrumbService,
          useValue: jasmine.createSpyObj<BreadcrumbService>('BreadcrumbService', ['setBreadcrumb']),
        },
      ],
    });
    component = TestBed.inject(OrgCreateComponent);
  });

  const fillOrg = (domain: string, domainVerified: boolean) => {
    component.name?.setValue('Example');
    component.domain?.setValue(domain);
    component.domainVerified?.setValue(domainVerified);
  };

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should set up the org with a verified domain if allowed and selected', () => {
    fillOrg('example.com', true);
    const req = component.buildSetupOrgRequest(true);
    expect(req.org).toEqual(jasmine.objectContaining({ domain: 'example.com', isDomainVerified: true }));
  });

  it('should never set up the org with a verified domain if not allowed', () => {
    fillOrg('example.com', true);
    const req = component.buildSetupOrgRequest(false);
    expect(req.org?.isDomainVerified).toBeFalse();
  });

  it('should not set up the org with a verified domain if not selected', () => {
    fillOrg('example.com', false);
    const req = component.buildSetupOrgRequest(true);
    expect(req.org?.isDomainVerified).toBeFalse();
  });

  it('should not mark an empty domain as verified', () => {
    fillOrg('  ', true);
    const req = component.buildSetupOrgRequest(true);
    expect(req.org?.isDomainVerified).toBeFalse();
  });

  it('should send the verified flag on finish', async () => {
    fillOrg('example.com', true);
    await component.finish(true);
    expect(setupOrg).toHaveBeenCalled();
    expect(setupOrg.calls.mostRecent().args[0].org).toEqual(jasmine.objectContaining({ isDomainVerified: true }));
  });
});
