import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Spacer } from '@nextui-org/react';
import { useTranslation } from 'react-i18next';
import React from 'react';

import {
    ServiceSourceType,
    getServiceName,
    getServiceSouceType,
    whetherPluginService,
} from '../../../../../../utils/service_instance';
import * as builtinServices from '../../../../../../services/tts';
import { PluginConfig } from '../../PluginConfig';

export default function ConfigModal(props) {
    const { serviceInstanceKey, pluginList, isOpen, onOpenChange, updateServiceInstanceList } = props;

    const { t } = useTranslation();

    // serviceInstanceKey 可能为空（还没选中任何服务），此时不能往下走，
    // 否则 getServiceSouceType(null) 会抛 TypeError，把整个设置页一起带崩（只剩标题栏）。
    const hasService = typeof serviceInstanceKey === 'string' && serviceInstanceKey !== '';
    const serviceSourceType = hasService ? getServiceSouceType(serviceInstanceKey) : null;
    const pluginServiceFlag = hasService ? whetherPluginService(serviceInstanceKey) : false;
    const serviceName = hasService ? getServiceName(serviceInstanceKey) : null;
    const builtinService = hasService && !pluginServiceFlag ? builtinServices[serviceName] : undefined;

    if (!hasService || (!pluginServiceFlag && !builtinService)) {
        return <></>;
    }

    const ConfigComponent = pluginServiceFlag ? PluginConfig : builtinService.Config;

    return pluginServiceFlag && !(serviceName in pluginList) ? (
        <></>
    ) : (
        <Modal
            isOpen={isOpen}
            onOpenChange={onOpenChange}
            scrollBehavior='inside'
        >
            <ModalContent className='max-h-[75vh]'>
                {(onClose) => (
                    <>
                        <ModalHeader>
                            {serviceSourceType === ServiceSourceType.BUILDIN && (
                                <>
                                    <img
                                        src={builtinService.info.icon}
                                        className='h-[24px] w-[24px] my-auto'
                                        draggable={false}
                                    />
                                    <Spacer x={2} />
                                    {t(`services.tts.${serviceName}.title`)}
                                </>
                            )}
                            {pluginServiceFlag && (
                                <>
                                    <img
                                        src={pluginList[serviceName].icon}
                                        className='h-[24px] w-[24px] my-auto'
                                        draggable={false}
                                    />

                                    <Spacer x={2} />
                                    {`${pluginList[serviceName].display} [${t('common.plugin')}]`}
                                </>
                            )}
                        </ModalHeader>
                        <ModalBody>
                            <ConfigComponent
                                name={serviceName}
                                instanceKey={serviceInstanceKey}
                                pluginType='translate'
                                pluginList={pluginList}
                                updateServiceList={updateServiceInstanceList}
                                onClose={onClose}
                            />
                        </ModalBody>
                        <ModalFooter>
                            <Button
                                color='danger'
                                variant='light'
                                onPress={onClose}
                            >
                                {t('common.cancel')}
                            </Button>
                        </ModalFooter>
                    </>
                )}
            </ModalContent>
        </Modal>
    );
}
