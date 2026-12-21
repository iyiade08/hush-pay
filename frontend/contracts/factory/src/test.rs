extern crate std;

use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, IssuerFlags},
    token::StellarAssetClient,
    xdr::{ScErrorCode, ScErrorType, ToXdr},
    Address, Bytes, BytesN, Env, Error, IntoVal, Symbol,
};
use stellar_confidential::{
    auditor::{storage as auditor_storage, ConfidentialAuditor, ConfidentialAuditorClient},
    compliance::{ComplianceConfig, ComplianceError},
    verifier::{CircuitType, ConfidentialVerifier},
    RegisterData, RegisterPayload,
};
use stellar_contract_utils::crypto::grumpkin::Grumpkin;

use crate::contract::{
    ConfidentialFactoryContract, ConfidentialFactoryContractClient, PERMISSIONED_AUDITOR_ID,
};

mod token {
    soroban_sdk::contractimport!(file = "testdata/confidential_compliant_token_example.wasm");
}

mod allowlist {
    soroban_sdk::contractimport!(file = "testdata/confidential_allowlist_policy_example.wasm");
}

mod vanilla {
    soroban_sdk::contractimport!(file = "testdata/confidential_vanilla_token_example.wasm");
}

mod blocklist {
    soroban_sdk::contractimport!(file = "testdata/confidential_blocklist_policy_example.wasm");
}

// The generated client mirrors the token's seven-argument constructor.
#[allow(clippy::too_many_arguments)]
mod permissioned {
    soroban_sdk::contractimport!(file = "testdata/confidential_permissioned_token_example.wasm");
}

mod registry {
    soroban_sdk::contractimport!(file = "testdata/confidential_auditor_example.wasm");
}

const AUDITOR_ID: u32 = 0;

#[contract]
struct MockVerifier;

#[contractimpl(contracttrait)]
impl ConfidentialVerifier for MockVerifier {
    fn register_verification_key(_e: &Env, _ct: CircuitType, _vk: Bytes, _op: Address) {}

    fn update_verification_key(_e: &Env, _ct: CircuitType, _vk: Bytes, _op: Address) {}

    fn verify_proof(_e: &Env, _ct: CircuitType, _pi: Bytes, _proof: Bytes) -> bool {
        true
    }
}

#[contract]
struct MockAuditor;

#[contractimpl(contracttrait)]
impl ConfidentialAuditor for MockAuditor {
    fn register_key(e: &Env, auditor_id: u32, point: BytesN<64>, _operator: Address) {
        auditor_storage::register_key(e, auditor_id, &point);
    }

    fn rotate_key(_e: &Env, _auditor_id: u32, _new_point: BytesN<64>, _operator: Address) {}
}

struct Harness<'a> {
    e: Env,
    factory: ConfidentialFactoryContractClient<'a>,
    underlying_asset: Address,
    verifier: Address,
    auditor: Address,
}

fn setup<'a>() -> Harness<'a> {
    let e = Env::default();
    e.mock_all_auths();

    let token_wasm_hash = e.deployer().upload_contract_wasm(token::WASM);
    let allowlist_wasm_hash = e.deployer().upload_contract_wasm(allowlist::WASM);
    let vanilla_wasm_hash = e.deployer().upload_contract_wasm(vanilla::WASM);
    let blocklist_wasm_hash = e.deployer().upload_contract_wasm(blocklist::WASM);
    let permissioned_wasm_hash = e.deployer().upload_contract_wasm(permissioned::WASM);
    let registry_wasm_hash = e.deployer().upload_contract_wasm(registry::WASM);
    let factory = e.register(
        ConfidentialFactoryContract,
        (
            token_wasm_hash,
            allowlist_wasm_hash,
            vanilla_wasm_hash,
            blocklist_wasm_hash,
            permissioned_wasm_hash,
            registry_wasm_hash,
        ),
    );

    let underlying_asset = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
    let verifier = e.register(MockVerifier, ());
    let auditor = e.register(MockAuditor, ());
    ConfidentialAuditorClient::new(&e, &auditor).register_key(
        &AUDITOR_ID,
        &Grumpkin::generator(&e),
        &Address::generate(&e),
    );

    Harness {
        factory: ConfidentialFactoryContractClient::new(&e, &factory),
        underlying_asset,
        verifier,
        auditor,
        e,
    }
}

impl Harness<'_> {
    fn predict_token(&self, admin: &Address, compliance: &ComplianceConfig, salt: u32) -> Address {
        self.factory.predict_token_address(
            admin,
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            compliance,
            &salt,
        )
    }

    fn deploy_token(&self, admin: &Address, compliance: &ComplianceConfig, salt: u32) -> Address {
        self.factory.deploy_token(
            admin,
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            compliance,
            &salt,
        )
    }

    fn deploy_allowlist_and_token(
        &self,
        policy_admin: &Address,
        policy_manager: &Address,
        token_admin: &Address,
        sac_passthrough: bool,
        salt: u32,
    ) -> (Address, Address) {
        self.factory.deploy_allowlist_and_token(
            policy_admin,
            policy_manager,
            token_admin,
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            &sac_passthrough,
            &salt,
        )
    }
}

impl Harness<'_> {
    fn predict_vanilla(&self, salt: u32) -> Address {
        self.factory.predict_vanilla_token_address(
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            &salt,
        )
    }

    fn deploy_vanilla(&self, salt: u32) -> Address {
        self.factory.deploy_vanilla_token(
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            &salt,
        )
    }

    fn deploy_blocklist_and_token(
        &self,
        policy_admin: &Address,
        policy_manager: &Address,
        token_admin: &Address,
        sac_passthrough: bool,
        salt: u32,
    ) -> (Address, Address) {
        self.factory.deploy_blocklist_and_token(
            policy_admin,
            policy_manager,
            token_admin,
            &self.underlying_asset,
            &self.verifier,
            &self.auditor,
            &sac_passthrough,
            &salt,
        )
    }
}

fn no_policy() -> ComplianceConfig {
    ComplianceConfig { policy: None, sac_passthrough: false }
}

fn register_data(e: &Env) -> Bytes {
    RegisterData {
        payload: RegisterPayload { y: Grumpkin::generator(e), pvk: Grumpkin::generator(e) },
        proof: Bytes::new(e),
    }
    .to_xdr(e)
}

fn existing_contract() -> Error {
    Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}

#[test]
fn deploy_token_returns_the_predicted_address() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let policy = Address::generate(&h.e);
    let compliance = ComplianceConfig { policy: Some(policy.clone()), sac_passthrough: true };

    let predicted = h.predict_token(&admin, &compliance, 0);
    let deployed = h.deploy_token(&admin, &compliance, 0);

    assert_eq!(deployed, predicted);
    let token = token::Client::new(&h.e, &deployed);
    assert_eq!(token.get_admin(), Some(admin));
    assert_eq!(
        token.compliance_config(),
        Some(token::ComplianceConfig { policy: Some(policy), sac_passthrough: true })
    );
}

#[test]
fn deploy_allowlist_returns_the_predicted_address() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    let predicted = h.factory.predict_allowlist_address(&admin, &manager, &0);
    let deployed = h.factory.deploy_allowlist(&admin, &manager, &0);

    assert_eq!(deployed, predicted);
    let allowlist = allowlist::Client::new(&h.e, &deployed);
    assert_eq!(allowlist.get_admin(), Some(admin));
    assert!(allowlist.has_role(&manager, &Symbol::new(&h.e, "manager")).is_some());
}

#[test]
fn deploy_allowlist_and_token_returns_the_predicted_addresses() {
    let h = setup();
    let policy_admin = Address::generate(&h.e);
    let policy_manager = Address::generate(&h.e);
    let token_admin = Address::generate(&h.e);

    let (policy, token) =
        h.deploy_allowlist_and_token(&policy_admin, &policy_manager, &token_admin, true, 7);

    assert_eq!(policy, h.factory.predict_allowlist_address(&policy_admin, &policy_manager, &7));
    let compliance = ComplianceConfig { policy: Some(policy.clone()), sac_passthrough: true };
    assert_eq!(token, h.predict_token(&token_admin, &compliance, 7));
    assert_eq!(
        token::Client::new(&h.e, &token).compliance_config(),
        Some(token::ComplianceConfig { policy: Some(policy), sac_passthrough: true })
    );
}

#[test]
fn token_is_gated_by_the_allowlist_deployed_alongside_it() {
    let h = setup();
    let policy_admin = Address::generate(&h.e);
    let policy_manager = Address::generate(&h.e);
    let token_admin = Address::generate(&h.e);
    let alice = Address::generate(&h.e);

    let (policy, token) =
        h.deploy_allowlist_and_token(&policy_admin, &policy_manager, &token_admin, false, 0);
    let token = token::Client::new(&h.e, &token);

    assert_eq!(
        token.try_register(&alice, &AUDITOR_ID, &register_data(&h.e)),
        Err(Ok(ComplianceError::NotAuthorizedByPolicy.into()))
    );

    allowlist::Client::new(&h.e, &policy).allow(&alice, &policy_manager);
    token.register(&alice, &AUDITOR_ID, &register_data(&h.e));
    assert_eq!(token.confidential_balance(&alice).auditor_id, AUDITOR_ID);
}

#[test]
fn repeating_a_deploy_fails() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    h.deploy_token(&admin, &no_policy(), 0);
    assert_eq!(
        h.factory.try_deploy_token(
            &admin,
            &h.underlying_asset,
            &h.verifier,
            &h.auditor,
            &no_policy(),
            &0
        ),
        Err(Ok(existing_contract()))
    );

    h.factory.deploy_allowlist(&admin, &manager, &0);
    assert_eq!(h.factory.try_deploy_allowlist(&admin, &manager, &0), Err(Ok(existing_contract())));

    h.deploy_allowlist_and_token(&admin, &manager, &admin, false, 1);
    assert_eq!(
        h.factory.try_deploy_allowlist_and_token(
            &admin,
            &manager,
            &admin,
            &h.underlying_asset,
            &h.verifier,
            &h.auditor,
            &false,
            &1
        ),
        Err(Ok(existing_contract()))
    );
}

#[test]
fn a_different_salt_yields_a_new_address() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    let first_token = h.deploy_token(&admin, &no_policy(), 0);
    let second_token = h.deploy_token(&admin, &no_policy(), 1);
    assert_ne!(first_token, second_token);

    let first_allowlist = h.factory.deploy_allowlist(&admin, &manager, &0);
    let second_allowlist = h.factory.deploy_allowlist(&admin, &manager, &1);
    assert_ne!(first_allowlist, second_allowlist);
}

#[test]
fn every_argument_changes_the_address() {
    let h = setup();
    let a = Address::generate(&h.e);
    let b = Address::generate(&h.e);
    let with_policy = ComplianceConfig { policy: Some(a.clone()), sac_passthrough: false };
    let with_sac = ComplianceConfig { policy: None, sac_passthrough: true };
    let predict_token = |admin: &Address,
                         underlying_asset: &Address,
                         verifier: &Address,
                         auditor: &Address,
                         compliance: &ComplianceConfig,
                         salt: u32| {
        h.factory.predict_token_address(
            admin,
            underlying_asset,
            verifier,
            auditor,
            compliance,
            &salt,
        )
    };
    let (u, v, au) = (&h.underlying_asset, &h.verifier, &h.auditor);

    let addresses = [
        predict_token(&a, u, v, au, &no_policy(), 0),
        predict_token(&b, u, v, au, &no_policy(), 0),
        predict_token(&a, &b, v, au, &no_policy(), 0),
        predict_token(&a, u, &b, au, &no_policy(), 0),
        predict_token(&a, u, v, &b, &no_policy(), 0),
        predict_token(&a, u, v, au, &with_policy, 0),
        predict_token(&a, u, v, au, &with_sac, 0),
        predict_token(&a, u, v, au, &no_policy(), 1),
        h.factory.predict_allowlist_address(&a, &b, &0),
        h.factory.predict_allowlist_address(&b, &a, &0),
        h.factory.predict_allowlist_address(&a, &a, &0),
        h.factory.predict_allowlist_address(&a, &b, &1),
    ];

    for (i, address) in addresses.iter().enumerate() {
        for other in &addresses[i + 1..] {
            assert_ne!(address, other);
        }
    }
}

// ################## DEMO SUPERSET ##################

#[test]
fn deploy_vanilla_token_returns_the_predicted_address() {
    let h = setup();
    let alice = Address::generate(&h.e);

    let predicted = h.predict_vanilla(0);
    let deployed = h.deploy_vanilla(0);

    assert_eq!(deployed, predicted);
    let token = vanilla::Client::new(&h.e, &deployed);
    token.register(&alice, &AUDITOR_ID, &register_data(&h.e));
    assert_eq!(token.confidential_balance(&alice).auditor_id, AUDITOR_ID);
}

#[test]
fn deploy_blocklist_returns_the_predicted_address() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    let predicted = h.factory.predict_blocklist_address(&admin, &manager, &0);
    let deployed = h.factory.deploy_blocklist(&admin, &manager, &0);

    assert_eq!(deployed, predicted);
    let blocklist = blocklist::Client::new(&h.e, &deployed);
    assert_eq!(blocklist.get_admin(), Some(admin));
    assert!(blocklist.has_role(&manager, &Symbol::new(&h.e, "manager")).is_some());
}

#[test]
fn deploy_blocklist_and_token_returns_the_predicted_addresses() {
    let h = setup();
    let policy_admin = Address::generate(&h.e);
    let policy_manager = Address::generate(&h.e);
    let token_admin = Address::generate(&h.e);

    let (policy, token) =
        h.deploy_blocklist_and_token(&policy_admin, &policy_manager, &token_admin, true, 7);

    assert_eq!(policy, h.factory.predict_blocklist_address(&policy_admin, &policy_manager, &7));
    let compliance = ComplianceConfig { policy: Some(policy.clone()), sac_passthrough: true };
    assert_eq!(token, h.predict_token(&token_admin, &compliance, 7));
    assert_eq!(
        token::Client::new(&h.e, &token).compliance_config(),
        Some(token::ComplianceConfig { policy: Some(policy), sac_passthrough: true })
    );
}

#[test]
fn token_is_gated_by_the_blocklist_deployed_alongside_it() {
    let h = setup();
    let policy_admin = Address::generate(&h.e);
    let policy_manager = Address::generate(&h.e);
    let token_admin = Address::generate(&h.e);
    let alice = Address::generate(&h.e);
    let bob = Address::generate(&h.e);

    let (policy, token) =
        h.deploy_blocklist_and_token(&policy_admin, &policy_manager, &token_admin, false, 0);
    let token = token::Client::new(&h.e, &token);

    blocklist::Client::new(&h.e, &policy).block(&alice, &policy_manager);
    assert_eq!(
        token.try_register(&alice, &AUDITOR_ID, &register_data(&h.e)),
        Err(Ok(ComplianceError::NotAuthorizedByPolicy.into()))
    );

    token.register(&bob, &AUDITOR_ID, &register_data(&h.e));
    assert_eq!(token.confidential_balance(&bob).auditor_id, AUDITOR_ID);
}

/// The reason the demo kinds tag their salt: allowlist and blocklist share
/// the `(admin, manager)` constructor, and the chain salt ignores the wasm.
#[test]
fn allowlist_and_blocklist_with_identical_arguments_both_deploy() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    let allowlist = h.factory.deploy_allowlist(&admin, &manager, &0);
    let blocklist = h.factory.deploy_blocklist(&admin, &manager, &0);

    assert_ne!(allowlist, blocklist);
    assert!(!allowlist::Client::new(&h.e, &allowlist).allowed(&admin));
    assert!(!blocklist::Client::new(&h.e, &blocklist).blocked(&admin));
}

#[test]
fn repeating_a_demo_deploy_fails() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let manager = Address::generate(&h.e);

    h.deploy_vanilla(0);
    assert_eq!(
        h.factory.try_deploy_vanilla_token(&h.underlying_asset, &h.verifier, &h.auditor, &0),
        Err(Ok(existing_contract()))
    );

    h.factory.deploy_blocklist(&admin, &manager, &0);
    assert_eq!(h.factory.try_deploy_blocklist(&admin, &manager, &0), Err(Ok(existing_contract())));

    h.deploy_blocklist_and_token(&admin, &manager, &admin, false, 1);
    assert_eq!(
        h.factory.try_deploy_blocklist_and_token(
            &admin,
            &manager,
            &admin,
            &h.underlying_asset,
            &h.verifier,
            &h.auditor,
            &false,
            &1
        ),
        Err(Ok(existing_contract()))
    );
}

#[test]
fn every_kind_and_argument_changes_the_address() {
    let h = setup();
    let a = Address::generate(&h.e);
    let b = Address::generate(&h.e);
    let (u, v, au) = (&h.underlying_asset, &h.verifier, &h.auditor);
    let predict_vanilla =
        |underlying_asset: &Address, verifier: &Address, auditor: &Address, salt: u32| {
            h.factory.predict_vanilla_token_address(underlying_asset, verifier, auditor, &salt)
        };

    let addresses = [
        predict_vanilla(u, v, au, 0),
        predict_vanilla(&b, v, au, 0),
        predict_vanilla(u, &b, au, 0),
        predict_vanilla(u, v, &b, 0),
        predict_vanilla(u, v, au, 1),
        h.factory.predict_blocklist_address(&a, &b, &0),
        h.factory.predict_blocklist_address(&b, &a, &0),
        h.factory.predict_blocklist_address(&a, &a, &0),
        h.factory.predict_blocklist_address(&a, &b, &1),
        // Upstream kinds over the same arguments.
        h.factory.predict_allowlist_address(&a, &b, &0),
        h.factory.predict_allowlist_address(&a, &a, &0),
        h.predict_token(&a, &no_policy(), 0),
    ];

    for (i, address) in addresses.iter().enumerate() {
        for other in &addresses[i + 1..] {
            assert_ne!(address, other);
        }
    }
}

// ################## PERMISSIONED DEPLOYMENT ##################

/// A SAC administered by `admin` whose issuer requires authorization, as the
/// institution space's asset does: a new balance is unauthorized until the
/// admin authorizes it.
fn auth_required_sac(e: &Env, admin: &Address) -> Address {
    let sac = e.register_stellar_asset_contract_v2(admin.clone());
    sac.issuer().set_flag(IssuerFlags::RequiredFlag);
    sac.address()
}

#[test]
fn deploy_permissioned_token_sets_up_all_three_contracts() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let approver = Address::generate(&h.e);
    let sac = auth_required_sac(&h.e, &admin);
    let key = Grumpkin::generator(&h.e);
    let approver = Some(approver);

    let predicted =
        h.factory.predict_permissioned_addresses(&admin, &sac, &h.verifier, &approver, &3);
    let (auditor, policy, token) =
        h.factory.deploy_permissioned_token(&admin, &sac, &h.verifier, &key, &approver, &3);
    assert_eq!((auditor.clone(), policy.clone(), token.clone()), predicted);

    // The registry: admin and manager, the key under the designated id.
    let registry = registry::Client::new(&h.e, &auditor);
    assert_eq!(registry.get_admin(), Some(admin.clone()));
    assert!(registry.has_role(&admin, &Symbol::new(&h.e, "manager")).is_some());
    assert_eq!(registry.get_key(&PERMISSIONED_AUDITOR_ID), key);

    // The allowlist: admin and manager.
    let list = allowlist::Client::new(&h.e, &policy);
    assert_eq!(list.get_admin(), Some(admin.clone()));
    assert!(list.has_role(&admin, &Symbol::new(&h.e, "manager")).is_some());

    // The token: its policy and passthrough, auditor, approver and the admin's roles.
    let t = permissioned::Client::new(&h.e, &token);
    assert_eq!(t.get_admin(), Some(admin.clone()));
    assert_eq!(
        t.compliance_config(),
        Some(permissioned::ComplianceConfig { policy: Some(policy), sac_passthrough: true })
    );
    assert_eq!(
        t.permissioned_config(),
        Some(permissioned::PermissionedConfig { auditor_id: PERMISSIONED_AUDITOR_ID, approver })
    );
    for role in ["freezer", "clawback", "config_manager"] {
        assert!(t.has_role(&admin, &Symbol::new(&h.e, role)).is_some(), "{role}");
    }

    // The SAC lets the token hold the asset; any other new holder is not.
    let asset = StellarAssetClient::new(&h.e, &sac);
    assert!(asset.authorized(&token));
    assert!(!asset.authorized(&Address::generate(&h.e)));
}

/// One authorization by the admin covers the call and every step under it,
/// which is what lets the admin's account sign it as the transaction source.
#[test]
fn deploy_permissioned_token_is_authorized_once_by_the_admin() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let sac = auth_required_sac(&h.e, &admin);

    h.factory.deploy_permissioned_token(
        &admin,
        &sac,
        &h.verifier,
        &Grumpkin::generator(&h.e),
        &None,
        &0,
    );

    let auths = h.e.auths();
    assert_eq!(auths.len(), 1);
    let (who, invocation) = &auths[0];
    assert_eq!(who, &admin);
    assert_eq!(
        invocation.function,
        soroban_sdk::testutils::AuthorizedFunction::Contract((
            h.factory.address.clone(),
            Symbol::new(&h.e, "deploy_permissioned_token"),
            (
                admin.clone(),
                sac,
                h.verifier.clone(),
                Grumpkin::generator(&h.e),
                None::<Address>,
                0u32
            )
                .into_val(&h.e),
        ))
    );
    // register_key, three grant_role, set_authorized.
    assert_eq!(invocation.sub_invocations.len(), 5);
}

#[test]
fn repeating_a_permissioned_deploy_fails() {
    let h = setup();
    let admin = Address::generate(&h.e);
    let sac = auth_required_sac(&h.e, &admin);
    let key = Grumpkin::generator(&h.e);

    h.factory.deploy_permissioned_token(&admin, &sac, &h.verifier, &key, &None, &0);
    assert_eq!(
        h.factory.try_deploy_permissioned_token(&admin, &sac, &h.verifier, &key, &None, &0),
        Err(Ok(existing_contract()))
    );

    let (_, _, again) =
        h.factory.deploy_permissioned_token(&admin, &sac, &h.verifier, &key, &None, &1);
    assert!(permissioned::Client::new(&h.e, &again).get_admin().is_some());
}

/// The permissioned kind's registry and allowlist take `(admin, admin)`, the
/// constructor arguments of a plain allowlist or blocklist; their tags keep
/// the addresses apart.
#[test]
fn permissioned_addresses_differ_from_every_other_kind() {
    let h = setup();
    let a = Address::generate(&h.e);
    let b = Address::generate(&h.e);
    let predict = |admin: &Address, approver: Option<Address>, salt: u32| {
        h.factory.predict_permissioned_addresses(
            admin,
            &h.underlying_asset,
            &h.verifier,
            &approver,
            &salt,
        )
    };

    let (auditor, policy, token) = predict(&a, None, 0);
    let mut addresses = std::vec![
        auditor,
        policy,
        token,
        predict(&a, Some(b.clone()), 0).2,
        predict(&a, None, 1).2,
        predict(&b, None, 0).2,
        h.factory.predict_allowlist_address(&a, &a, &0),
        h.factory.predict_blocklist_address(&a, &a, &0),
    ];
    addresses.sort();
    addresses.dedup();
    assert_eq!(addresses.len(), 8);
}
